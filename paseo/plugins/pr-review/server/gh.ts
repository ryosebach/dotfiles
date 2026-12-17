import { execCommand } from "@getpaseo/plugin/server";

/** Large pull requests return several megabytes of file data. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

type Variables = Record<string, string | number | boolean | undefined>;

/** Runs `gh` with an argument list, never through a shell, and returns its standard output. */
export async function gh(args: string[]): Promise<string> {
  try {
    const { stdout } = await execCommand("gh", args, { maxBuffer: MAX_OUTPUT_BYTES, timeout: TIMEOUT_MS });
    return stdout;
  } catch (error) {
    throw new Error(describeFailure(error));
  }
}

/** Runs a GraphQL query with variables. Errors in the response are thrown. */
export async function graphql<Data>(query: string, variables: Variables = {}): Promise<Data> {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [key, value] of Object.entries(variables)) {
    if (value === undefined) continue;
    // -f passes a raw string. -F converts types, but it reads a value starting with "@" as a file
    // path, so it is used only for numbers and booleans.
    if (typeof value === "string") args.push("-f", `${key}=${value}`);
    else args.push("-F", `${key}=${String(value)}`);
  }
  const body = JSON.parse(await gh(args)) as { data?: Data | null; errors?: { message?: string }[] };
  const messages = graphqlMessages(body);
  if (messages) throw new Error(messages);
  if (!body.data) throw new Error("GitHub から空の応答が返りました。");
  return body.data;
}

/** Fetches every page of a REST list endpoint, such as `repos/o/r/pulls/1/files?per_page=100`. */
export async function restList<Item>(path: string): Promise<Item[]> {
  const pages = JSON.parse(await gh(["api", "--paginate", "--slurp", path])) as Item[][];
  return pages.flat();
}

function graphqlMessages(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const errors = (body as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || errors.length === 0) return null;
  return errors.map((error) => (error && typeof error.message === "string" ? error.message : String(error))).join("\n");
}

function describeFailure(error: unknown): string {
  const failure = (error ?? {}) as { code?: unknown; stderr?: unknown; stdout?: unknown; message?: unknown };
  if (failure.code === "ENOENT") return "gh コマンドが見つかりません。GitHub CLI をインストールしてください。";
  const stderr = typeof failure.stderr === "string" ? failure.stderr.trim() : "";
  if (/gh auth login|not logged in/i.test(stderr)) {
    return "gh にログインしていません。ターミナルで gh auth login を実行してください。";
  }
  if (typeof failure.stdout === "string" && failure.stdout.trim().startsWith("{")) {
    try {
      const messages = graphqlMessages(JSON.parse(failure.stdout));
      if (messages) return messages;
    } catch {
      // Not JSON after all; fall through to stderr.
    }
  }
  if (stderr) return stderr;
  return typeof failure.message === "string" ? failure.message : String(error);
}
