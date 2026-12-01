/**
 * CapMarkets CPI feasibility probe — no on-chain call, no funds.
 * Builds the exact pm-AMM swap instruction the guard would CPI into
 * (client.ix.swap) and prints every account meta + the instruction data.
 *
 * What this proves:
 *  - the full account set the guard must pass as remaining accounts,
 *  - whether the ONLY signer is the trader (signer privilege propagates
 *    through CPI), or whether a PDA signature is required (which would
 *    block the passthrough design),
 *  - the instruction data layout (discriminator + args) the guard's
 *    `trade` instruction must reproduce/verify.
 *
 * Usage: node spike-cpi-accounts.cjs
 * Needs a market PDA: uses app/spike-state.json if present, else derives
 * a market PDA for id 0 (accounts only — no chain write either way).
 */
const fs = require("fs");
const path = require("path");
const { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");

const RPC = "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const KEYPAIR_PATH = path.join(__dirname, "spike-keypair.json");
const STATE_PATH = path.join(__dirname, "spike-state.json");

async function main() {
  const connection = new Connection(RPC, "confirmed");
  let keypair;
  if (fs.existsSync(KEYPAIR_PATH)) {
    keypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(KEYPAIR_PATH, "utf8"))));
  } else {
    keypair = Keypair.generate();
    console.log("no spike keypair yet — using throwaway (not saved):", keypair.publicKey.toBase58());
  }

  const provider = new AnchorProvider(connection, new Wallet(keypair), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);

  let marketPda;
  if (fs.existsSync(STATE_PATH)) {
    const state = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
    marketPda = new PublicKey(state.marketPda);
    console.log("using market from spike-state.json:", marketPda.toBase58());
  } else {
    marketPda = client.marketPda(0);
    console.log("no spike state — using derived market PDA for id 0:", marketPda.toBase58());
  }

  const ix = await client.ix.swap({
    signer: keypair.publicKey,
    market: marketPda,
    direction: "usdcToYes",
    amountIn: 5_000_000,
    minOutput: 1,
  });

  console.log("\n=== swap instruction ===");
  console.log("programId:", ix.programId.toBase58());
  console.log("data (hex):", Buffer.from(ix.data).toString("hex"));
  console.log("data length:", ix.data.length, "bytes");
  console.log("accounts:", ix.keys.length);
  ix.keys.forEach((k, i) => {
    console.log(`  [${i}] ${k.pubkey.toBase58()} signer=${k.isSigner} writable=${k.isWritable}`);
  });
  const signers = ix.keys.filter((k) => k.isSigner);
  console.log("\nsigners required:", signers.length, signers.map((k) => k.pubkey.toBase58()).join(", "));
  console.log("trader is signer:", signers.some((k) => k.pubkey.equals(keypair.publicKey)));
  console.log("any PDA signer (non-trader signer)?", signers.some((k) => !k.pubkey.equals(keypair.publicKey)));

  // Also print the createMarket instruction accounts for reference (guard
  // does not CPI createMarket, but the market-creation path matters Dec 3).
  console.log("\nCPI FEASIBILITY: if signers == [trader] only, the guard can");
  console.log("pass this instruction through as a CPI after its cap check.");
}

main().catch((e) => {
  console.error("PROBE FAILED:", e);
  process.exit(1);
});
