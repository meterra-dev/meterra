import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FileLocalState } from "../src/local";

const VAULT = "0x00000000000000000000000000000000000000aA";
const fresh = () => mkdtempSync(join(tmpdir(), "meterra-local-"));

describe("FileLocalState", () => {
  it("keeps the TensorGrid key per vault, readable only by the user", () => {
    const dir = fresh();
    const a = new FileLocalState(VAULT, { dir, home: fresh() });
    expect(a.tensorgridKey()).toBeUndefined();
    a.saveTensorgridKey("tgk_1");
    expect(new FileLocalState(VAULT, { dir, home: fresh() }).tensorgridKey()).toBe("tgk_1");
    const file = join(dir, VAULT.toLowerCase(), "tensorgrid.json");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("uses the user's own SSH key when there is one", () => {
    const home = fresh();
    mkdirSync(join(home, ".ssh"));
    writeFileSync(join(home, ".ssh", "id_ed25519.pub"), "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOwn me@laptop\n");
    writeFileSync(join(home, ".ssh", "id_ed25519"), "private");
    const key = new FileLocalState(VAULT, { dir: fresh(), home }).sshKey();
    expect(key).toEqual({ publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOwn me@laptop", privateKeyPath: join(home, ".ssh", "id_ed25519"), created: false });
  });

  it("makes one SSH key when the machine has none, and reuses it", () => {
    const dir = fresh();
    const home = fresh();
    const first = new FileLocalState(VAULT, { dir, home }).sshKey();
    expect(first.created).toBe(true);
    expect(first.privateKeyPath).toBe(join(dir, "ssh", "meterra_ed25519"));
    expect(readFileSync(first.privateKeyPath!, "utf8")).toMatch(/^-----BEGIN OPENSSH PRIVATE KEY-----\n/);
    const again = new FileLocalState(VAULT, { dir, home }).sshKey();
    expect(again).toEqual({ ...first, created: false });
  });
});
