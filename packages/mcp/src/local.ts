import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Address } from "viem";

/** An SSH key the agent can use to reach rented machines. */
export interface SshKey {
  publicKey: string;
  /** Where the matching private key is, when Meterra knows. */
  privateKeyPath: string | null;
  /** True when Meterra made this key just now. */
  created: boolean;
}

/** What the agent keeps on its own machine so it needs no manual setup steps. */
export interface LocalState {
  tensorgridKey(): string | undefined;
  saveTensorgridKey(key: string): void;
  sshKey(): SshKey;
}

/** Keeps everything in memory. Used by tests and the hosted read-only API. */
export class MemoryLocalState implements LocalState {
  private tg: string | undefined;
  private ssh: SshKey | undefined;
  constructor(private readonly makeSsh: () => SshKey = () => ({ ...generateSshKey("meterra"), privateKeyPath: null, created: true })) {}
  tensorgridKey() {
    return this.tg;
  }
  saveTensorgridKey(key: string) {
    this.tg = key;
  }
  sshKey() {
    this.ssh ??= this.makeSsh();
    return this.ssh;
  }
}

/**
 * Files under ~/.meterra (or METERRA_HOME), readable only by the current user:
 * <vault>/tensorgrid.json holds the vault's TensorGrid API key, and ssh/ holds a key Meterra made
 * when the machine had none of its own.
 */
export class FileLocalState implements LocalState {
  private readonly dir: string;
  private cachedSsh: SshKey | undefined;

  constructor(
    private readonly vault: Address,
    options: { dir?: string; home?: string } = {},
  ) {
    this.dir = options.dir ?? process.env.METERRA_HOME ?? join(homedir(), ".meterra");
    this.home = options.home ?? homedir();
  }

  private readonly home: string;

  private get tgFile() {
    return join(this.dir, this.vault.toLowerCase(), "tensorgrid.json");
  }

  tensorgridKey(): string | undefined {
    if (!existsSync(this.tgFile)) return undefined;
    try {
      const key = (JSON.parse(readFileSync(this.tgFile, "utf8")) as { apiKey?: unknown }).apiKey;
      return typeof key === "string" && key ? key : undefined;
    } catch {
      return undefined;
    }
  }

  saveTensorgridKey(key: string): void {
    writePrivate(this.tgFile, JSON.stringify({ apiKey: key, createdAt: new Date().toISOString() }, null, 2));
  }

  sshKey(): SshKey {
    if (this.cachedSsh) return this.cachedSsh;
    // The user's own key comes first, so they can connect the way they always do.
    for (const name of ["id_ed25519", "id_ecdsa", "id_rsa"]) {
      const pub = join(this.home, ".ssh", `${name}.pub`);
      if (!existsSync(pub)) continue;
      const publicKey = readFileSync(pub, "utf8").trim();
      if (!/^(ssh-ed25519|ecdsa-sha2-\S+|ssh-rsa) \S+/.test(publicKey)) continue;
      const priv = join(this.home, ".ssh", name);
      this.cachedSsh = { publicKey, privateKeyPath: existsSync(priv) ? priv : null, created: false };
      return this.cachedSsh;
    }
    const priv = join(this.dir, "ssh", "meterra_ed25519");
    if (existsSync(`${priv}.pub`) && existsSync(priv)) {
      this.cachedSsh = { publicKey: readFileSync(`${priv}.pub`, "utf8").trim(), privateKeyPath: priv, created: false };
      return this.cachedSsh;
    }
    const key = generateSshKey("meterra");
    writePrivate(priv, key.privateKey);
    writeFileSync(`${priv}.pub`, `${key.publicKey}\n`, { mode: 0o644 });
    this.cachedSsh = { publicKey: key.publicKey, privateKeyPath: priv, created: true };
    return this.cachedSsh;
  }
}

function writePrivate(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    // Windows ignores POSIX modes; the file still sits in the user's own profile folder.
  }
}

// --------------------------------------------------------------------------------------------------
// SSH keys in OpenSSH format, made with Node's own crypto so nothing else needs installing.
// --------------------------------------------------------------------------------------------------

function sshString(data: Buffer | string): Buffer {
  const body = typeof data === "string" ? Buffer.from(data) : data;
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  return Buffer.concat([len, body]);
}

function uint32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
}

/** A new Ed25519 key pair: the public key as one authorized_keys line, the private key as an OpenSSH file. */
export function generateSshKey(comment: string): { publicKey: string; privateKey: string } {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" }) as { d: string; x: string };
  const seed = Buffer.from(jwk.d, "base64url");
  const pub = Buffer.from(jwk.x, "base64url");
  const pubBlob = Buffer.concat([sshString("ssh-ed25519"), sshString(pub)]);

  const check = randomBytes(4).readUInt32BE(0);
  let secret = Buffer.concat([
    uint32(check),
    uint32(check),
    sshString("ssh-ed25519"),
    sshString(pub),
    sshString(Buffer.concat([seed, pub])),
    sshString(comment),
  ]);
  const pad: number[] = [];
  for (let i = 1; (secret.length + pad.length) % 8 !== 0; i++) pad.push(i);
  secret = Buffer.concat([secret, Buffer.from(pad)]);

  const blob = Buffer.concat([
    Buffer.from("openssh-key-v1\0"),
    sshString("none"),
    sshString("none"),
    sshString(""),
    uint32(1),
    sshString(pubBlob),
    sshString(secret),
  ]);
  const b64 = blob.toString("base64").match(/.{1,70}/g)!.join("\n");
  return {
    publicKey: `ssh-ed25519 ${pubBlob.toString("base64")} ${comment}`,
    privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${b64}\n-----END OPENSSH PRIVATE KEY-----\n`,
  };
}
