const { mode, campaignDir, pluginRoot, issues } = args
const prefix = args.agentPrefix === undefined ? DEFAULT_AGENT_PREFIX : args.agentPrefix
const role = (name) => `${prefix}${name}`
const bun = (script) => `bun run --cwd ${pluginRoot} scripts/${script}`
// Every role reads the whole unit: a member that needs a clarification, a security review or a UI gate sets it for all.
const unitContext = (it) =>
  it.milestone
    ? ` (lead of initiative ${it.milestone.initiative} milestone ${it.milestone.milestone}, one unit and one pull request for ${membersOf(it).map((n) => `#${n}`).join(', ')}: read every one of these issues and judge them together)`
    : ''
// The script judges the text it reads, so an issue edited since the owner accepted it reaches no role (trusted-authors.md).
const issueTextCommand = `${bun('issue-text.ts')} --campaign-dir ${campaignDir} --issue <N>`
const context = (it) =>
  `issue #${it.issue}${unitContext(it)}, campaign dir ${campaignDir}, plugin root ${pluginRoot} (where you need the title or body of an issue, read it only with \`${issueTextCommand}\`; when it prints none, stop and return the issue as not read)`
// The implementer works in a worktree, so it needs the main clone's paths to find the plan and staged manifest.
const stateDir = campaignDir.replace(/\/+$/, '')
const repoRoot = stateDir.replace(/\/\.blackhole$/, '')
const implementPaths = (it) =>
  `Repo root: ${repoRoot}. Plan file: ${stateDir}/plans/issue-${it.issue}.md. Staged manifest: ${stateDir}/staged/${it.issue}/manifest.json. ` +
  `Run the carry step with --staging-root ${repoRoot} from the worktree.`

const investigatorNotes = (it) => `${stateDir}/plans/issue-${it.issue}-{research,investigation,analysis}.md`
