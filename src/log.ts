// One-line logs. Tokens and keys are removed even if they turn up inside another library's error text.
const secrets = new Set<string>();

export function guardSecret(value: string | null | undefined): void {
  if (value && value.length >= 8) secrets.add(value);
}

export function redact(input: unknown): string {
  let text = input instanceof Error ? `${input.name}: ${input.message}` : String(input ?? '');
  for (const secret of secrets) text = text.split(secret).join('[hidden]').split(encodeURIComponent(secret)).join('[hidden]');
  return text
    .replace(/(access_token["']?\s*[=:]\s*["']?)[^&\s"']+/gi, '$1[hidden]')
    .replace(/(Bearer\s+)\S+/gi, '$1[hidden]')
    .replace(/\b(IG|EA)[A-Za-z0-9_-]{30,}/g, '[hidden]');
}

export type Log = (level: 'info' | 'warn' | 'error', message: string, detail?: unknown) => void;

export const consoleLog: Log = (level, message, detail) => {
  const line = `${new Date().toISOString()} ${level} ${redact(message)}${detail === undefined ? '' : ` | ${redact(detail)}`}`;
  (level === 'error' ? console.error : console.log)(line.replace(/[\r\n]+/g, ' '));
};

export const quietLog: Log = () => {};
