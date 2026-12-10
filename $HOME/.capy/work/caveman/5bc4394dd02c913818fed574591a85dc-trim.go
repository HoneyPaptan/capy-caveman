// Package trim is query-aware context compression: given a context and the
// current ask it returns a verbatim subset of the context's lines, in their
// original order, with one short marker line where lines were removed. It
// never rewrites a line.
//
// Each line is scored by a small embedded two-stage gradient-boosted tree
// model over lexical, structural, positional and contextual features; an
// operating point turns the scores into a selection (via exact O(N) Viterbi
// token-knapsack DP with payload-shape calibration, or legacy thresholding).
// Pure Go, deterministic, no network and no files at runtime. It fails closed:
// an unknown operating point, an unusable model, a blank or vague query, a
// small or oversized input, a line that reads as a marker or a cut too small
// to matter returns the context unchanged.
package trim2

import (
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
)

const (
	maxContextBytes = 8 << 20
	maxContextLines = 200_000
	maxQueryBytes   = 8 << 10
)

const MaxContextBytes = maxContextBytes

// Payload shape classes detected in O(N) from line structure (zero oracle labels).
const (
	ShapeCode       = "code"
	ShapeDiff       = "diff"
	ShapeLog        = "log"
	ShapeGrep       = "grep"
	ShapeStructured = "structured"
	ShapeProse      = "prose"
)

// Policy turns line scores into a selection.
type Policy struct {
	// Legacy threshold knobs (used when Lambda <= 0).
	// Floor keeps every line scoring at least this share of the context's best line.
	Floor float64 `json:"floor,omitempty"`
	// AbsFloor, when > 0, also requires a line's probability to be at least
	// this absolute threshold (unless kept by TopK or Mass).
	AbsFloor float64 `json:"abs_floor,omitempty"`
	// Mass, when > 0 (in (0, 1]), enables nucleus (top-P) selection.
	Mass float64 `json:"mass,omitempty"`

	// Viterbi DP token-knapsack knobs (enabled when Lambda > 0).
	// Maximizes sum_{i kept}(pEff[i]^ProbPower - effLam * tok[i]^TokenBeta)
	//         - sum_{omitted runs}(effLam * MarkerTokens^TokenBeta)
	//         + sum_{adjacent kept}(Cohesion * min(pEff[i], pEff[i-1]))
	Lambda       float64            `json:"lambda,omitempty"`
	ProbPower    float64            `json:"prob_power,omitempty"`
	TokenBeta    float64            `json:"token_beta,omitempty"`
	MarkerTokens float64            `json:"marker_tokens,omitempty"`
	Cohesion     float64            `json:"cohesion,omitempty"`
	RelMix       float64            `json:"rel_mix,omitempty"`    // blends p[i] with p[i]/maxP (0..1) for cross-domain calibration
	MeanScale    float64            `json:"mean_scale,omitempty"` // scales lambda by (meanP/0.08)^MeanScale to align short high-prob vs long low-prob contexts
	ShapeScale   map[string]float64 `json:"shape_scale,omitempty"`

	// TopK always keeps the K best-scoring non-blank lines.
	TopK int `json:"top_k,omitempty"`
	// Context keeps this many lines on each side of a seed line.
	Context int `json:"context,omitempty"`
	// PadMinShare, when > 0, applies Context padding only around seed lines
	// whose score is at least PadMinShare * best_score.
	PadMinShare float64 `json:"pad_min_share,omitempty"`
	// CodeContext / CodePadMinShare apply extra local context around high-score
	// lines in source-code payloads (protecting control-flow guards and Edit blocks).
	CodeContext     int     `json:"code_context,omitempty"`
	CodePadMinShare float64 `json:"code_pad_min_share,omitempty"`
	// Headers keeps up to this many enclosing block headers (after stripping
	// any line-number gutter) and, when > 0, the opening section line.
	Headers int `json:"headers,omitempty"`
	// CodeHeaders overrides Headers (when > Headers) for ShapeCode payloads so
	// enclosing function/class/if-guard chains stay verbatim.
	CodeHeaders int `json:"code_headers,omitempty"`
	// KeepHead and KeepTail always preserve the first/last non-blank lines.
	KeepHead int `json:"keep_head,omitempty"`
	KeepTail int `json:"keep_tail,omitempty"`
	// Gap fills a run of at most this many removed lines between kept lines.
	Gap int `json:"gap,omitempty"`
	// MaxGapBytes, when > 0, fills a gap of <= Gap lines only when the removed
	// lines total at most MaxGapBytes.
	MaxGapBytes int `json:"max_gap_bytes,omitempty"`
	// MinChars returns contexts shorter than this unchanged.
	MinChars int `json:"min_chars,omitempty"`
	// MinCodeChars, when > MinChars, fails closed on small active code files
	// so Edit / apply_patch blocks are never broken.
	MinCodeChars int `json:"min_code_chars,omitempty"`
	// MinQueryTerms, when > 0, fails closed when the query has fewer than this
	// many informative (non-stopword) terms and no code/path/error identifiers.
	MinQueryTerms int `json:"min_query_terms,omitempty"`
	// MinCut returns the context unchanged when the selection would remove
	// less than this share of its bytes.
	MinCut float64 `json:"min_cut,omitempty"`
}

// Points are the named operating points, from conservative to maximum compression.
var Points = map[string]Policy{
	"conservative": {
		Lambda: 0.0060, ProbPower: 1.15, TokenBeta: 0.50, MarkerTokens: 5.5, Cohesion: 0.02, MeanScale: 0.85,
		ShapeScale: map[string]float64{ShapeCode: 0.90, ShapeDiff: 1.05, ShapeGrep: 1.25, ShapeStructured: 1.20, ShapeLog: 1.50, ShapeProse: 1.25},
		TopK: 3, Headers: 1, CodeHeaders: 3, CodeContext: 1, CodePadMinShare: 0,
		Gap: 1, MaxGapBytes: 40, MinChars: 512, MinCodeChars: 1200, MinQueryTerms: 2, MinCut: 0.05,
	},
	"balanced": {
		Lambda: 0.0130, ProbPower: 1.0, TokenBeta: 0.50, MarkerTokens: 5.5, Cohesion: 0.02, MeanScale: 0.40,
		ShapeScale: map[string]float64{ShapeCode: 0.85, ShapeDiff: 1.00, ShapeGrep: 1.20, ShapeStructured: 1.15, ShapeLog: 1.45, ShapeProse: 1.05},
		TopK: 3, Headers: 1, CodeHeaders: 3, CodeContext: 1, CodePadMinShare: 0,
		Gap: 1, MaxGapBytes: 40, MinChars: 512, MinCodeChars: 900, MinQueryTerms: 2, MinCut: 0.05,
	},
	"aggressive": {
		Lambda: 0.0155, ProbPower: 1.05, TokenBeta: 0.50, MarkerTokens: 5.5, Cohesion: 0.02, MeanScale: 0.40,
		ShapeScale: map[string]float64{ShapeCode: 0.95, ShapeDiff: 1.05, ShapeGrep: 1.25, ShapeStructured: 1.20, ShapeLog: 1.50, ShapeProse: 1.15},
		TopK: 3, Headers: 1, CodeHeaders: 2,
		Gap: 1, MaxGapBytes: 40, MinChars: 512, MinCodeChars: 512, MinQueryTerms: 1, MinCut: 0.05,
	},
	"max": {
		Lambda: 0.0190, ProbPower: 1.15, TokenBeta: 0.50, MarkerTokens: 5.5, Cohesion: 0.02, MeanScale: 0.40,
		ShapeScale: map[string]float64{ShapeCode: 1.00, ShapeDiff: 1.05, ShapeGrep: 1.25, ShapeStructured: 1.20, ShapeLog: 1.45, ShapeProse: 1.15},
		TopK: 3, Headers: 1, CodeHeaders: 2,
		Gap: 1, MaxGapBytes: 40, MinChars: 512, MinCodeChars: 512, MinQueryTerms: 1, MinCut: 0.05,
	},
	// smart_max pairs Edit-safe balanced pruning on source code and diffs with
	// max pruning on high-volume non-code outputs (logs, search, prose, dumps).
	// Shape dispatch happens deterministically from context bytes inside Compress.
	"smart_max": {
		Lambda: 0.0190, ProbPower: 1.15, TokenBeta: 0.50, MarkerTokens: 5.5, Cohesion: 0.02, MeanScale: 0.40,
		TopK: 3, Headers: 1, CodeHeaders: 3, CodeContext: 1, CodePadMinShare: 0,
		Gap: 1, MaxGapBytes: 40, MinChars: 512, MinCodeChars: 900, MinQueryTerms: 2, MinCut: 0.05,
	},
}

// DefaultPoint is used when Options.Point is empty.
const DefaultPoint = "balanced"

// Options selects how much to keep.
type Options struct {
	Point  string
	Policy *Policy
	// Forest, when non-nil, overrides the embedded model (for offline evals).
	Forest *Forest
	// AnnotateOmitted, when true, appends compact verified summaries of each
	// omitted run (e.g. verified 0 error/warn counts on logs, omitted symbol
	// ranges on code, omitted file paths on diffs) so coding agents trust
	// elided spans without making speculative recovery calls. Defaults to false
	// to keep bare `… N lines …` markers for golden compatibility.
	AnnotateOmitted bool
}

// Result is the outcome of one Compress call.
type Result struct {
	Output                  string
	KeptLines, RemovedLines int
	Point                   string
	Policy                  Policy
	Unchanged               bool
	Reason                  string
}

// Compress keeps the lines of context that the query needs. A blank query is
// no query: the context comes back unchanged.
func Compress(context, query string, opts Options) Result { /* caveman: body elided */ }

func normByteLen(s string) int { /* caveman: body elided */ }

func refineScoresForSelection(lines []string, scores []float64, query, shape string) []float64 { /* caveman: body elided */ }

// Score splits context at "\n" and returns its lines with each line's keep
// probability for the query; blank lines score 0. Fails closed on oversized
// inputs matching Compress's safety caps.
func Score(context, query string) ([]string, []float64, error) { /* caveman: body elided */ }

// ScoreWith scores context with an explicit Forest (supports both single-stage
// KEEP v1 and two-stage contextual stacked KEEP v2 models).
func ScoreWith(m *Forest, context, query string) ([]string, []float64) { /* caveman: body elided */ }

// sampleShapeIndices picks up to 90 non-blank line indices spread across head,
// middle, and tail so long file docstrings or git-show commit messages never
// blind shape detection.
func sampleShapeIndices(lines []string) []int { /* caveman: body elided */ }

func isDelimitedTableRow(s string, sep byte) int { /* caveman: body elided */ }

var (
	codeExtraPrefixes = []string{
		"#!/", "set -", "export ", "echo ", "rsync ", "systemctl ", "chmod ", "mkdir ",
		"create table ", "create policy ", "create or replace ", "create index ", "create function ", "create view ",
		"select ", "insert into ", "alter table ", "drop table ", "update ", "delete from ", "with check ",
		"resource \"", "data \"", "module \"", "variable \"", "output \"", "provider \"", "terraform {",
		"from ", "workdir ", "copy ", "run ", "env ", "expose ", "cmd ", "entrypoint ", "arg ",
		".phony:", "elif ", "else:", "except ", "finally:", "try:", "with ", "yield ", "raise ",
	}
	logfmtLevelRe = regexp.MustCompile(`(?i)(?:\blevel=(?:info|debug|trace|warn|warning|error|fatal|panic)\b|"level"\s*:\s*"(?:info|debug|trace|warn|warning|error|fatal|panic)"|\[(?:info|debug|trace|warn|warning|error|fatal|crit)\])`)
)

// ClassifyShape detects the payload shape deterministically in O(1) over up to
// 90 non-blank lines sampled from head, middle, and tail (zero oracle labels).
func ClassifyShape(lines []string) string { /* caveman: body elided */ }

var wholeContentExhaustiveRe = regexp.MustCompile(
	`(?i)(?:` +
		`\b(?:review|audit|check|read|inspect|summarize|explain)\s+(?:the\s+|this\s+)?(?:whole|entire|full|complete|all)\b` +
		`|\b(?:count|list|find|check|verify|enumerate|show|give|extract|compare|sum|total|dump|print)\s+(?:me\s+)?(?:all|every)\b` +
		`|\bhow\s+many\b` +
		`|\b(?:count|sum|enumerate)\s+(?:the\s+)?\w+\b` +
		`|\bwhat\s+are\s+all\b` +
		`|\bwhich\s+files\b` +
		`|\blist\s+(?:the\s+)?(?:endpoints|routes|functions|methods|keys|vars|variables|env|environment|errors|tests|files|items|rows|records|imports|dependencies|fields|options|flags)\b` +
		`|\bevery\s+(?:single\s+)?(?:line|file|occurrence|match|instance|item|test|error|function|method|route|endpoint|field|key|row|record|entry|warning|import|config|case|branch|call|note)\b` +
		`|\bline\s+by\s+line\b` +
		`|(?:逐行|整个文件|所有函数|全部文件|列出所有|统计所有|todo\s+el\s+archivo|l[ií]nea\s+por\s+l[ií]nea)` +
		`)`,
)

var bareContinuationRe = regexp.MustCompile(
	`(?i)^\s*(?:fix\s+it|continue|proceed|go\s+ahead|yes|ok|okay|do\s+it|looks?\s+good|lgtm|ship\s+it)[\s.,!?]*$`,
)

var criticalErrPinRe = regexp.MustCompile(
	`(?i)(?:` +
		`\berror:|(?-i:\bERROR\s+\S)|\blevel=(?:error|fatal|panic)\b|"level"\s*:\s*"(?:error|fatal|panic)"|\[(?:error|fatal|crit)\]` +
		`|exception:|traceback\b|panic:|fatal:` +
		`|\b(?:assertionerror|typeerror|syntaxerror|referenceerror|keyerror|valueerror|runtimeerror|attributeerror|importerror|modulenotfounderror|nullpointerexception)\b` +
		`|\b(?:oomkilled|econnrefused|etimedout|sigsegv|segfault)\b` +
		`|\bstatus[=:]\s*5\d\d\b` +
		`|---\s+fail:|^\s*fail\t|^\s*failed\s+\S|(?-i:^\s*FAIL\s+\S)` +
		`)`,
)

// IsWholeContentQuery reports whether query explicitly asks to inspect, count,
// enumerate, or review the entire payload (so even structural body-elision
// should fail closed verbatim).
func IsWholeContentQuery(query string) bool { /* caveman: body elided */ }

func isExhaustiveQuery(query string) bool { /* caveman: body elided */ }

// ShouldRefuseQuery reports whether a human query should fail closed verbatim
// under the named operating point (blank, exhaustive whole-file/count-all ask,
// or vague filler-only query). Callers that enrich the scoring query with tool
// metadata should check the bare human query with ShouldRefuseQuery first so
// tool paths cannot bypass vague/exhaustive refusal.
func ShouldRefuseQuery(query, point string) bool { /* caveman: body elided */ }

var vagueFillerWords = map[string]bool{
	"ok": true, "okay": true, "yes": true, "yep": true, "sure": true, "thanks": true,
	"continue": true, "go": true, "proceed": true, "done": true, "next": true,
	"please": true, "fix": true, "check": true, "look": true, "help": true,
	"this": true, "that": true, "now": true, "try": true, "again": true, "run": true,
	"do": true, "did": true, "does": true, "can": true, "could": true, "would": true,
	"should": true, "will": true, "have": true, "has": true, "had": true, "just": true,
	"make": true, "work": true, "working": true, "not": true, "still": true,
	"broken": true, "wrong": true, "issue": true, "problem": true, "bug": true,
	"stuff": true, "thing": true, "here": true, "there": true, "you": true,
	"we": true, "me": true, "my": true, "your": true, "same": true, "also": true,
	"yet": true, "lgtm": true, "ship": true, "ahead": true, "good": true,
	"继续": true, "好的": true, "谢谢": true,
}

func isVagueQuery(query string, minTerms int) bool { /* caveman: body elided */ }

// Apply selects lines by score and renders them: kept lines verbatim, one
// marker line per removed run. Fails closed on mismatched slices and sanitizes
// non-finite scores so callers can never trigger panics or NaN propagation.
func (p Policy) Apply(lines []string, scores []float64) (string, int) { /* caveman: body elided */ }

func (p Policy) applyWithOptions(lines []string, scores []float64, annotate bool) (string, int) { /* caveman: body elided */ }

func unchanged(context, name string, policy Policy, reason string) Result { /* caveman: body elided */ }

func lineCount(context string) int { /* caveman: body elided */ }

var markerLine = regexp.MustCompile(`(?m)^[ \t]*… \d+ lines?(?: \([^\n]{1,140}\))? …[ \t\r]*$`)

func fastLineTokens(line string) float64 { /* caveman: body elided */ }

// selectViterbi solves the exact O(N) token-knapsack DP over line keep/drop states.
func selectViterbi(lines []string, score []float64, blank []bool, order []int, shape string, p Policy) []bool { /* caveman: body elided */ }

func selectLines(lines []string, score []float64, blank []bool, indent, section []int, shape string, p Policy) []bool { /* caveman: body elided */ }

var sectionPrefixes = []string{"# ", "## ", "### ", "#### ", "[start of ", "==> ", "diff --git ", "File: "}

func allBlank(b []bool) bool { /* caveman: body elided */ }

func renderWithOptions(lines []string, keep []bool, final bool, shape string, annotate bool) (string, int) { /* caveman: body elided */ }

func marker(n int) string { /* caveman: body elided */ }
