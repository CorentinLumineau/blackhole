import * as path from 'path';
import ts from 'typescript';

/** What a cited test file proves, read from its syntax tree. */

const KINDS: Record<string, Callee['kind']> = { describe: 'describe', xdescribe: 'describe', it: 'test', xit: 'test', test: 'test', xtest: 'test' };
/** A block under one of these does not run, or only on some hosts or conditions. */
const NOT_PROOF_MODIFIERS = new Set(['skip', 'todo', 'skipIf', 'todoIf', 'if', 'failing']);
/** `it.each(table)` and its like build the function that declares the block; they declare none. */
const FACTORIES = new Set(['each', 'skipIf', 'todoIf', 'if']);
const JS_EXT_RE = /\.[cm]?[jt]sx?$/;

type Callee = { kind: 'describe' | 'test'; skipped: boolean };
type Block = Callee & { start: number; end: number; title: ts.Expression | undefined; live: boolean };

const isFactory = (expr: ts.Expression): boolean => ts.isPropertyAccessExpression(expr) && FACTORIES.has(expr.name.text);

/** The `describe`/`it`/`test` an expression stands for, through modifiers, factories and local aliases. */
function resolve(expr: ts.Expression, aliases: ReadonlyMap<string, Callee>): Callee | undefined {
  if (ts.isIdentifier(expr)) {
    const kind = Object.hasOwn(KINDS, expr.text) ? KINDS[expr.text] : undefined;
    return kind ? { kind, skipped: expr.text.startsWith('x') } : aliases.get(expr.text);
  }
  if (ts.isPropertyAccessExpression(expr)) {
    const base = resolve(expr.expression, aliases);
    return base && { kind: base.kind, skipped: base.skipped || NOT_PROOF_MODIFIERS.has(expr.name.text) };
  }
  if (ts.isCallExpression(expr)) return resolve(expr.expression, aliases);
  if (ts.isTaggedTemplateExpression(expr)) return resolve(expr.tag, aliases);
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr)) return resolve(expr.expression, aliases);
  if (ts.isConditionalExpression(expr)) {
    const branches = [resolve(expr.whenTrue, aliases), resolve(expr.whenFalse, aliases)].filter((b) => b !== undefined);
    return branches.length ? { kind: branches[0].kind, skipped: branches.some((b) => b.skipped) } : undefined;
  }
  return undefined;
}

/** Whether a block is given something to run: a function that is not empty, or one referred to by name. */
function hasBody(args: ts.NodeArray<ts.Expression>): boolean {
  const rest = args.slice(1);
  const fn = rest.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
  if (fn) return !ts.isBlock(fn.body) || fn.body.statements.length > 0;
  return rest.some((a) => ts.isIdentifier(a) || ts.isPropertyAccessExpression(a) || ts.isCallExpression(a));
}

function walk(node: ts.Node, visit: (n: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

export interface TestProof {
  /** Whether `at` is inside a test that runs and does something, or in the title of a `describe` holding one. */
  isProofAt: (at: number) => boolean;
  /** Whether some string names the module's file: its name with the extension, or a path to it. */
  namesModule: (modulePath: string) => boolean;
}

export function readTestProof(fileName: string, text: string): TestProof {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const aliases = new Map<string, Callee>();
  const blocks: Block[] = [];
  const strings: string[] = [];

  walk(source, (node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) strings.push(node.text);
    // A call that declares a block binds no alias; a factory's result does.
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
      && (!ts.isCallExpression(node.initializer) || isFactory(node.initializer.expression))) {
      const callee = resolve(node.initializer, aliases);
      if (callee) aliases.set(node.name.text, callee);
    }
    if (!ts.isCallExpression(node) || isFactory(node.expression)) return;
    const callee = resolve(node.expression, aliases);
    if (!callee) return;
    const live = callee.kind === 'test' && hasBody(node.arguments);
    blocks.push({ ...callee, start: node.getStart(source), end: node.end, title: node.arguments[0], live });
  });

  // Outermost first: the walk visits a block before the blocks inside it.
  const enclosing = (at: number): Block[] => blocks.filter((b) => b.start <= at && at < b.end);
  const runs = (at: number): boolean => !enclosing(at).some((b) => b.skipped);

  return {
    isProofAt(at) {
      if (!runs(at)) return false;
      const around = enclosing(at);
      if (around.some((b) => b.live)) return true;
      const inner = around.at(-1);
      if (inner?.kind !== 'describe' || !inner.title || at < inner.title.getStart(source) || at >= inner.title.end) return false;
      return blocks.some((b) => b.live && b.start > inner.start && b.end <= inner.end && runs(b.start));
    },
    namesModule(modulePath) {
      const file = path.basename(modulePath);
      const stem = file.replace(JS_EXT_RE, '');
      return strings.some((s) => {
        const last = s.slice(s.lastIndexOf('/') + 1);
        if (last.replace(JS_EXT_RE, '') !== stem) return false;
        return JS_EXT_RE.test(last) || s.includes('/') || file === stem;
      });
    },
  };
}
