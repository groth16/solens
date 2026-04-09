import { Connection, PublicKey, LAMPORTS_PER_SOL } from "@solana/web3.js";

const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022_PROGRAM_ID = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

const RPC_URL = process.env.SOLANA_RPC_URL!;

function getConnection() {
  return new Connection(RPC_URL, "confirmed");
}

export async function getSOLBalance(walletAddress: string) {
  const connection = getConnection();
  const pubkey = new PublicKey(walletAddress);
  const lamports = await connection.getBalance(pubkey);
  const sol = lamports / LAMPORTS_PER_SOL;
  return { sol, lamports };
}

interface TokenInfo {
  mint: string;
  amount: number;
  decimals: number;
  address: string;
}

async function fetchTokensForProgram(
  connection: Connection,
  owner: PublicKey,
  programId: PublicKey
): Promise<TokenInfo[]> {
  try {
    const result = await connection.getParsedTokenAccountsByOwner(owner, { programId });
    return result.value
      .map((account) => {
        const info = account.account.data.parsed.info;
        return {
          mint: info.mint as string,
          amount: info.tokenAmount.uiAmount as number,
          decimals: info.tokenAmount.decimals as number,
          address: account.pubkey.toBase58(),
        };
      })
      .filter((t) => t.amount > 0);
  } catch (e) {
    console.error(`[solana] Token fetch failed for program ${programId.toBase58()}:`, e);
    return [];
  }
}

export async function getTokenAccounts(walletAddress: string) {
  const connection = getConnection();
  const pubkey = new PublicKey(walletAddress);

  const [splTokens, token2022Tokens] = await Promise.all([
    fetchTokensForProgram(connection, pubkey, TOKEN_PROGRAM_ID),
    fetchTokensForProgram(connection, pubkey, TOKEN_2022_PROGRAM_ID),
  ]);

  return [...splTokens, ...token2022Tokens];
}

export async function getWalletOverview(walletAddress: string) {
  const [balance, tokens] = await Promise.all([
    getSOLBalance(walletAddress),
    getTokenAccounts(walletAddress),
  ]);

  return {
    address: walletAddress,
    solBalance: balance.sol,
    tokenCount: tokens.length,
    tokens,
  };
}
