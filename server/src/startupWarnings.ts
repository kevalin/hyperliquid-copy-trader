export interface StartupWarning {
  readonly level: "warn";
  readonly message: string;
  readonly context: Record<string, unknown>;
}

export function collectStartupWarnings(input: {
  readonly masterKeySource: "env" | "file";
  readonly accessPassword?: string | undefined;
}): StartupWarning[] {
  const warnings: StartupWarning[] = [];
  if (input.masterKeySource === "file") {
    warnings.push({
      level: "warn",
      message:
        "Master key separation warning: using local master key file because ENCRYPTION_KEY is not set. Inject ENCRYPTION_KEY explicitly and keep an offline backup in production.",
      context: { masterKeySource: "file", encryptionKeyConfigured: false },
    });
  }
  if (!input.accessPassword || input.accessPassword.trim() === "") {
    warnings.push({
      level: "warn",
      message:
        "ACCESS_PASSWORD is not set; HTTP access is protected only by loopback binding. Set ACCESS_PASSWORD when exposing the console.",
      context: { accessPasswordConfigured: false },
    });
  }
  return warnings;
}
