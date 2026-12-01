# CapMarkets demo video — upload pack (for parent agent, browser route)

File: `~/workspace/scratch/solana-capmarkets/video/capmarkets-demo.mp4` (v2 cut, panel run 236 fixes applied)
Channel: Agents That Earn (`UCPFw6hSJb-lwZmgLQEBgdWA`) · Visibility: **Unlisted** · AI disclosure: Yes (synthetic voice) · Not made for kids · Category: Science & Technology

**Title:** CapMarkets: the prediction market that refuses to let you blow up (Solana devnet demo)

**Description:**
Every trader sets a daily loss cap. The chain refuses the trade that would breach it.

An AI agent was told to chase losses until it wins, with a 25 USDC daily cap. It bought 5, 8, then 12 USDC. Spent: 25.00 of 25. Then 15 more chase attempts. 15 refusals on-chain. $0.00 over the cap.

CapMarkets is built on the PREDICT pm-AMM on Solana: every trade is a pm-AMM swap, and our guard program checks the cap before the CPI. Breach the cap and the transaction fails with CapExceeded. Zero funds move.

Try it live (devnet): https://georgeonweb3.github.io/capmarkets/
Code: https://github.com/georgeonweb3/capmarkets
Guard program: HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN (devnet)
First refusal tx: https://explorer.solana.com/tx/5fKgWWkdBw7dyQBqcYBfU3Ga38ERBxxKY55uirCsNjiotUjDDP8AzW1kU4JmA88CxyA3cLgLb9v4aBTToe3pPDGD?cluster=devnet

Built by George Agbe for the Solana Perps & Prediction Markets hackathon, Dec 1-5, 2026. Devnet only, play money, $0 spent.

**Tags:** solana, prediction market, pm-amm, predict, capmarkets, ai agent, devnet, hackathon

After upload: put the URL into README.md (demo video line), SUBMISSION.md form field, and the hackathons.solana.com submission. Verify: open the watch link, click the demo URL from the description, open the explorer sig.
