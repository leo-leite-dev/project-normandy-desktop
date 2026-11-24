import { invoke } from "@tauri-apps/api/core";

export interface NormandyQaBridgeStatus {
  configured: boolean;
  connected: boolean;
  endpoint: string | null;
  projectId: string | null;
  worktreeId: string | null;
}

export interface NormandyQaBridgeConfiguration {
  endpoint: string;
  projectId: string;
  worktreeId: string;
  directory: string;
  token: string;
}

function parseStatus(value: unknown): NormandyQaBridgeStatus {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("A Normandy retornou um estado inválido para a ponte QA.");
  }
  const status = value as Record<string, unknown>;
  if (
    typeof status.configured !== "boolean" ||
    typeof status.connected !== "boolean" ||
    !(status.endpoint === null || typeof status.endpoint === "string") ||
    !(status.projectId === null || typeof status.projectId === "string") ||
    !(status.worktreeId === null || typeof status.worktreeId === "string")
  ) {
    throw new Error(
      "A Normandy retornou um estado incompleto para a ponte QA.",
    );
  }
  if (status.endpoint) {
    let url: URL;
    try {
      url = new URL(status.endpoint);
    } catch {
      throw new Error("O endpoint da ponte QA retornado é inválido.");
    }
    if (
      url.protocol !== "http:" ||
      !["127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    ) {
      throw new Error("A ponte QA só pode usar um endereço IP HTTP loopback.");
    }
  }
  return {
    configured: status.configured,
    connected: status.connected,
    endpoint: status.endpoint,
    projectId: status.projectId,
    worktreeId: status.worktreeId,
  };
}

export const normandyQaBridge = {
  async status(): Promise<NormandyQaBridgeStatus> {
    return parseStatus(await invoke<unknown>("normandy_qa_bridge_status"));
  },
  async configure(
    configuration: NormandyQaBridgeConfiguration,
  ): Promise<NormandyQaBridgeStatus> {
    return parseStatus(
      await invoke<unknown>("normandy_qa_bridge_configure", {
        input: configuration,
      }),
    );
  },
  async disable(): Promise<NormandyQaBridgeStatus> {
    return parseStatus(await invoke<unknown>("normandy_qa_bridge_disable"));
  },
  async captureScreenshot(): Promise<Uint8Array> {
    const value = await invoke<unknown>("normandy_qa_bridge_capture");
    if (!Array.isArray(value) || value.length < 24 || value.length > 4_000_000
      || value.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw new Error("A Normandy retornou dados inválidos para a screenshot QA.");
    }
    const bytes = Uint8Array.from(value as number[]);
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    if (!signature.every((byte, index) => bytes[index] === byte)
      || String.fromCharCode(...bytes.subarray(12, 16)) !== "IHDR") {
      throw new Error("A Normandy não recebeu um PNG real válido do OpenRP.");
    }
    return bytes;
  },
};
