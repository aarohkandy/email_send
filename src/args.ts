export type ParsedArgs = {
  command: string;
  flags: Record<string, string | boolean>;
};

export function parseArgs(argv: string[]): ParsedArgs {
  const [command = "help", ...values] = argv;
  const flags: Record<string, string | boolean> = {};

  for (let index = 0; index < values.length; index += 1) {
    const current = values[index];

    if (!current.startsWith("--")) {
      continue;
    }

    const [rawKey, inlineValue] = current.slice(2).split("=", 2);
    const key = rawKey.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

    if (inlineValue !== undefined) {
      flags[key] = cleanFlagValue(inlineValue);
      continue;
    }

    const next = values[index + 1];
    if (!next || next.startsWith("--")) {
      flags[key] = true;
      continue;
    }

    flags[key] = cleanFlagValue(next);
    index += 1;
  }

  return { command, flags };
}

function cleanFlagValue(value: string) {
  return value.replace(/\^/g, "");
}

export function stringFlag(flags: Record<string, string | boolean>, name: string) {
  const value = flags[name];
  return typeof value === "string" ? value : "";
}

export function booleanFlag(flags: Record<string, string | boolean>, name: string) {
  return flags[name] === true;
}

export function intFlag(flags: Record<string, string | boolean>, name: string) {
  const value = stringFlag(flags, name);

  if (!value) {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`--${name} must be a positive integer.`);
  }

  return parsed;
}

export function requireString(flags: Record<string, string | boolean>, name: string) {
  const value = stringFlag(flags, name);

  if (!value.trim()) {
    throw new Error(`Missing --${name}.`);
  }

  return value.trim();
}
