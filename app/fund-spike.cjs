/**
 * Fund the CapMarkets devnet spike wallet from George's Solana W1 devnet
 * balance (13.89 devnet SOL found Dec 1). Devnet only, test funds, $0.
 * W1 use on Solana is authorized by George (2026-11-16, any Solana use).
 * Key material is read from ~/.solana-wallets and never printed.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Connection, Keypair, PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL, sendAndConfirmTransaction } = require("@solana/web3.js");
const bs58 = require("bs58");

const W1 = "BRjy76ete4HWVZ8faepjvXNNeqyvpDdKtPyBXEZ1Z1a2";
const SPIKE = "3ZpytzhH46Y3sgu9rxFVa4Mew1L6QVRVNEY3KXX85PRV";
const AMOUNT_SOL = 4;

function loadKeypair(p) {
  const raw = fs.readFileSync(p, "utf8").trim();
  if (raw.startsWith("[")) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
  const decode = bs58.decode || (bs58.default && bs58.default.decode);
  return Keypair.fromSecretKey(decode(raw));
}

(async () => {
  const kp = loadKeypair(path.join(os.homedir(), ".solana-wallets", `${W1}.key`));
  if (kp.publicKey.toBase58() !== W1) { console.error("key mismatch, aborting"); process.exit(1); }
  const c = new Connection("https://api.devnet.solana.com", "confirmed");
  const before = await c.getBalance(kp.publicKey);
  console.log("W1 devnet SOL before:", before / LAMPORTS_PER_SOL);
  const tx = new Transaction().add(SystemProgram.transfer({
    fromPubkey: kp.publicKey,
    toPubkey: new PublicKey(SPIKE),
    lamports: AMOUNT_SOL * LAMPORTS_PER_SOL,
  }));
  const sig = await sendAndConfirmTransaction(c, tx, [kp], { commitment: "confirmed" });
  console.log("transfer sig:", sig);
  console.log("W1 devnet SOL after:", (await c.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL);
  console.log("spike devnet SOL after:", (await c.getBalance(new PublicKey(SPIKE))) / LAMPORTS_PER_SOL);
})().catch((e) => { console.error("ERR", e.message); process.exit(1); });
