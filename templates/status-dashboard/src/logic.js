function bhState(overview, nowMs) {
  const last = overview ? Date.parse(overview.last_activity_at) : NaN;
  const hours = overview ? Number(overview.stale_after_hours) : NaN;
  const ageMs = Number.isNaN(last) ? null : Math.max(0, nowMs - last);
  const stale = ageMs === null || Number.isNaN(hours) || ageMs > hours * 3600000;
  return { kind: stale ? 'stale' : String(overview && overview.state_kind), stale: stale, ageMs: ageMs };
}

function bhAgo(ageMs) {
  const min = Math.max(0, Math.round(ageMs / 60000));
  if (min < 60) return min + ' min ago';
  if (min < 48 * 60) return Math.round(min / 60) + ' h ago';
  return Math.round(min / 1440) + ' d ago';
}

function bhFreshness(overview, nowMs) {
  const s = bhState(overview, nowMs);
  const made = overview ? Date.parse(overview.generated_at) : NaN;
  return {
    changed: s.ageMs === null ? '—' : bhAgo(s.ageMs),
    refreshed: Number.isNaN(made) ? '—' : bhAgo(Math.max(0, nowMs - made)),
  };
}

// A selected stream that a refresh removed would leave every column empty, with no "All streams"
// button to clear it once one stream or none is left, so it is dropped.
function bhFilter(current, names) {
  return current && names.indexOf(current) < 0 ? '' : current;
}

var BH_DEC_KINDS = ['all', 'owner', 'parked', 'pareto', 'route', 'impl'];
var BH_DEC_FIRST = 10;
var BH_DEC_STEP = 20;

// The issue numbers a decisions row names; the dataset joins them with commas.
function bhIssuesOf(row) {
  return String(row.issues || '').split(',').filter(Boolean).map(Number);
}

// The rows one view shows: every kind but route for "all", route rows only for "route", then the issue filter.
// Each hit keeps its dataset index. A kind outside the closed list reads as "all", an issue that is not a positive integer as none.
function bhDecisionView(rows, opts) {
  var kind = BH_DEC_KINDS.indexOf(opts.kind) < 0 ? 'all' : opts.kind;
  var issue = Number.isInteger(opts.issue) && opts.issue > 0 ? opts.issue : null;
  var limit = Number.isInteger(opts.limit) && opts.limit >= 0 ? opts.limit : BH_DEC_FIRST;
  var hits = [];
  rows.forEach(function (r, i) {
    if (kind === 'all' ? r.kind === 'route' : r.kind !== kind) return;
    if (issue !== null && bhIssuesOf(r).indexOf(issue) < 0) return;
    hits.push({ r: r, i: i });
  });
  return { items: hits.slice(0, limit), total: hits.length, kind: kind, issue: issue };
}

// "#decisions?kind=route&issue=12" as a view; anything else is no view (null).
function bhDecisionHash(hash) {
  var m = /^#decisions\?(.*)$/.exec(String(hash || ''));
  if (!m) return null;
  var q = new URLSearchParams(m[1]);
  var issue = /^[1-9][0-9]*$/.test(q.get('issue') || '') ? Number(q.get('issue')) : null;
  return { kind: BH_DEC_KINDS.indexOf(q.get('kind')) < 0 ? 'all' : q.get('kind'), issue: issue };
}

function bhDecisionHref(kind, issue) {
  var parts = [];
  if (kind !== 'all') parts.push('kind=' + kind);
  if (issue !== null) parts.push('issue=' + issue);
  return '#decisions' + (parts.length ? '?' + parts.join('&') : '');
}
