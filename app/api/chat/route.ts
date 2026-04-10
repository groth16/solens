import { NextRequest, NextResponse } from "next/server";
import OpenAI from "openai";
import { getSOLBalance, getTokenAccounts, getWalletOverview } from "@/app/lib/solana";
import { getTokenPrices, resolveTokenMint, getSwapOrder, getDecimals } from "@/app/lib/jupiter";
import {
  searchPools,
  getPoolDetails,
  getUserPositionsForPool,
  buildAddLiquidityTx,
  buildRemoveLiquidityTx,
} from "@/app/lib/meteora";

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";

const SYSTEM_PROMPT = `You are Solens, a friendly and knowledgeable AI crypto assistant on Solana. You help users understand their wallet, assets, and the Solana ecosystem.

When users ask about their wallet or assets, use the available tools to fetch real-time data. Present information clearly and concisely. Format numbers nicely (e.g. 1.234 SOL). If a user has tokens, list them with their amounts.

You can help users with:
1. Token swaps using Jupiter DEX - use the initiate_swap tool
2. Providing liquidity on Meteora DLMM pools - use search_meteora_pools to find pools, then add_liquidity to deposit
3. Removing liquidity from Meteora pools - use get_user_positions to find positions, then remove_liquidity to withdraw

When showing a swap quote, clearly display:
- What they're swapping (amount + token)
- What they'll receive
- Then tell them to confirm the swap in the UI

When helping with Meteora liquidity:
- First search for the pool using search_meteora_pools with the token pair name (e.g. "SOL-USDC")
- Show pool details: name, TVL, APR, current price, bin step
- For adding liquidity, just specify the pool address, the token symbol the user wants to deposit, and the amount. The backend will calculate the matching amount for the other token automatically based on the pool's current price.
- For checking positions: just call get_user_positions once — it automatically scans transaction history to find all positions. Do NOT search pools first or call it multiple times.
- For removing liquidity, first use get_user_positions with the pool address to find the user's positions, then call remove_liquidity with the position address
- Liquidity is added using a Spot strategy around the active bin (current price)
- Always tell the user to confirm the transaction in the UI

Always be helpful, accurate, and concise.`;

const tools: OpenAI.Chat.Completions.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "get_wallet_address",
      description:
        "Returns the user's Solana wallet address. Use when the user asks for their address or public key.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "get_sol_balance",
      description:
        "Gets the SOL balance of the user's wallet. Use when the user asks about their SOL balance or funds.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "get_token_accounts",
      description:
        "Gets all SPL token holdings in the user's wallet. Use when the user asks about their tokens, assets, or portfolio.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "get_wallet_overview",
      description:
        "Gets a full overview of the wallet: SOL balance, all tokens, and token count. Use when the user wants a summary or full portfolio view.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "get_token_price",
      description:
        "Gets the current USD price of one or more tokens. Pass token symbols like SOL, USDC, BONK, JUP, etc.",
      parameters: {
        type: "object",
        properties: {
          tokens: {
            type: "array",
            items: { type: "string" },
            description: "Array of token symbols to get prices for (e.g. ['SOL', 'USDC', 'BONK'])",
          },
        },
        required: ["tokens"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "initiate_swap",
      description:
        "Initiates a token swap on Jupiter DEX. Use when the user wants to swap/exchange/trade one token for another. Returns a transaction for the user to approve. Examples: 'swap 0.1 SOL for USDC', 'buy 10 USDC with SOL', 'trade my BONK for SOL'.",
      parameters: {
        type: "object",
        properties: {
          inputToken: {
            type: "string",
            description: "The token symbol to swap FROM (e.g. 'SOL', 'USDC', 'BONK')",
          },
          outputToken: {
            type: "string",
            description: "The token symbol to swap TO (e.g. 'USDC', 'SOL', 'JUP')",
          },
          amount: {
            type: "number",
            description: "The amount of the input token to swap (in human-readable units, e.g. 0.1 for 0.1 SOL)",
          },
        },
        required: ["inputToken", "outputToken", "amount"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_meteora_pools",
      description:
        "Searches for Meteora DLMM liquidity pools by token pair. Use when the user asks about Meteora pools, wants to provide liquidity, or asks about LP opportunities. Returns pool details including TVL, APR, and current price.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search query - typically the token pair like 'SOL-USDC', 'SOL USDC', or a pool address",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_user_positions",
      description:
        "Gets the user's Meteora DLMM liquidity positions by scanning their recent transaction history. Call this ONCE with NO parameters to find all positions. Do NOT call it multiple times with different pool addresses — a single call finds everything. Do NOT call search_meteora_pools before this.",
      parameters: {
        type: "object",
        properties: {},
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_liquidity",
      description:
        "Adds liquidity to a Meteora DLMM pool. Creates a new position with Spot strategy around the current price. Use after searching for pools with search_meteora_pools. Only specify the token and amount the user wants to deposit — the backend will automatically calculate the matching amount for the other side based on the pool's current price. The user must confirm the transaction in the UI.",
      parameters: {
        type: "object",
        properties: {
          poolAddress: {
            type: "string",
            description: "The Meteora pool address (from search_meteora_pools results)",
          },
          depositToken: {
            type: "string",
            description: "The symbol of the token the user wants to deposit (e.g. 'USDC', 'SOL')",
          },
          depositAmount: {
            type: "number",
            description: "Amount of the deposit token in human-readable units (e.g. 0.5 for 0.5 USDC)",
          },
        },
        required: ["poolAddress", "depositToken", "depositAmount"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "remove_liquidity",
      description:
        "Removes liquidity from a Meteora DLMM pool position. Use after getting user positions with get_user_positions. Removes 100% of liquidity from the position by default and claims fees.",
      parameters: {
        type: "object",
        properties: {
          poolAddress: {
            type: "string",
            description: "The Meteora pool address",
          },
          positionAddress: {
            type: "string",
            description: "The position address (from get_user_positions results)",
          },
          percentage: {
            type: "number",
            description: "Percentage of liquidity to remove (1-100). Defaults to 100.",
          },
        },
        required: ["poolAddress", "positionAddress"],
      },
    },
  },
];

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

// Response type that can include an action for the frontend
interface ChatResponse {
  message: string;
  action?:
    | {
        type: "swap";
        transaction: string; // base64 VersionedTransaction
        requestId: string;
        inputToken: string;
        outputToken: string;
        amount: number;
        estimatedOutput: string | null;
      }
    | {
        type: "addLiquidity";
        transactions: string[]; // base64-encoded transactions (partially signed)
        poolAddress: string;
        positionAddress: string;
        poolName: string;
        amountX: number;
        amountY: number;
        tokenXSymbol: string;
        tokenYSymbol: string;
      }
    | {
        type: "removeLiquidity";
        transactions: string[]; // base64-encoded transactions
        poolAddress: string;
        positionAddress: string;
      };
}

export async function POST(request: NextRequest) {
  try {
    const { message, walletAddress, history } = (await request.json()) as {
      message: string;
      walletAddress: string | null;
      history: ChatMessage[];
    };

    if (!message) {
      return NextResponse.json({ error: "Message is required" }, { status: 400 });
    }

    const systemContent = walletAddress
      ? `${SYSTEM_PROMPT}\n\nThe user's connected Solana wallet address is: ${walletAddress}. You have tools available to fetch their on-chain data, initiate swaps, and manage Meteora liquidity positions. Always use the tools when the user asks about their wallet, balance, assets, prices, wants to swap tokens, or wants to provide/remove liquidity.`
      : `${SYSTEM_PROMPT}\n\nThe user has not connected a wallet yet. If they ask about their wallet, assets, swaps, or liquidity, ask them to log in first.`;

    console.log("[chat] walletAddress:", walletAddress, "| message:", message);

    // Filter history to only valid messages with string content
    const validHistory = (history || [])
      .filter((m) => m.content && typeof m.content === "string" && m.content.trim().length > 0)
      .map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));

    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: "system", content: systemContent },
      ...validHistory,
      { role: "user", content: message },
    ];

    const createParams: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
      model: MODEL,
      messages,
    };
    if (walletAddress) {
      createParams.tools = tools;
    }

    let response = await openai.chat.completions.create(createParams);

    let choice = response.choices[0];
    let pendingAction: ChatResponse["action"] | undefined;

    // Tool-call loop
    while (choice.message.tool_calls && choice.message.tool_calls.length > 0) {
      const toolCalls = choice.message.tool_calls;
      messages.push(choice.message);

      for (const toolCall of toolCalls) {
        if (toolCall.type !== "function") continue;

        let result: unknown;

        console.log("[chat] tool call:", toolCall.function.name, toolCall.function.arguments);

        if (!walletAddress) {
          result = { error: "No wallet connected. Please log in first." };
        } else {
          switch (toolCall.function.name) {
            case "get_wallet_address":
              result = { address: walletAddress };
              break;

            case "get_sol_balance":
              result = await getSOLBalance(walletAddress);
              break;

            case "get_token_accounts":
              result = await getTokenAccounts(walletAddress);
              break;

            case "get_wallet_overview":
              result = await getWalletOverview(walletAddress);
              break;

            case "get_token_price": {
              const args = JSON.parse(toolCall.function.arguments);
              const tokens: string[] = args.tokens;
              const mints: string[] = [];

              for (const symbol of tokens) {
                const mint = await resolveTokenMint(symbol);
                if (mint) mints.push(mint);
              }

              if (mints.length === 0) {
                result = { error: "Could not resolve any of the provided token symbols." };
              } else {
                const prices = await getTokenPrices(mints);
                // Map back to symbols for readability
                const priceMap: Record<string, string> = {};
                for (let i = 0; i < tokens.length; i++) {
                  const mint = await resolveTokenMint(tokens[i]);
                  const priceInfo = prices.find((p) => p.mint === mint);
                  if (priceInfo) {
                    priceMap[tokens[i].toUpperCase()] = `$${priceInfo.price}`;
                  }
                }
                result = { prices: priceMap };
              }
              break;
            }

            case "initiate_swap": {
              const args = JSON.parse(toolCall.function.arguments);
              const { inputToken, outputToken, amount } = args;

              try {
                const inputMint = await resolveTokenMint(inputToken);
                if (!inputMint) {
                  result = { error: `Could not resolve token: ${inputToken}` };
                  break;
                }

                const outputMint = await resolveTokenMint(outputToken);
                if (!outputMint) {
                  result = { error: `Could not resolve token: ${outputToken}` };
                  break;
                }

                const decimals = getDecimals(inputMint);
                const order = await getSwapOrder(inputMint, outputMint, amount, decimals, walletAddress);

                // Store the swap action to send to frontend
                pendingAction = {
                  type: "swap",
                  transaction: order.transaction,
                  requestId: order.requestId,
                  inputToken,
                  outputToken,
                  amount,
                  estimatedOutput: order.estimatedOutput,
                };

                const outputInfo = order.estimatedOutput
                  ? `You will receive approximately ${order.estimatedOutput} ${outputToken}.`
                  : "";

                result = {
                  success: true,
                  message: `Swap order created: ${amount} ${inputToken} for ${outputToken}. ${outputInfo} Transaction ready for user to sign and confirm.`,
                  requestId: order.requestId,
                  estimatedOutput: order.estimatedOutput,
                };
              } catch (error) {
                const msg = error instanceof Error ? error.message : "Swap order failed";
                result = { error: msg };
              }
              break;
            }

            case "search_meteora_pools": {
              const args = JSON.parse(toolCall.function.arguments);
              try {
                const pools = await searchPools(args.query);
                if (pools.length === 0) {
                  result = { message: "No pools found for that search query." };
                } else {
                  result = {
                    pools: pools.map((p) => ({
                      address: p.address,
                      name: p.name,
                      tokenXSymbol: p.tokenXSymbol,
                      tokenYSymbol: p.tokenYSymbol,
                      tokenXDecimals: p.tokenXDecimals,
                      tokenYDecimals: p.tokenYDecimals,
                      tvl: `$${p.tvl.toLocaleString()}`,
                      apr: `${p.apr.toFixed(2)}%`,
                      currentPrice: p.currentPrice,
                      binStep: p.binStep,
                      volume24h: `$${p.volume24h.toLocaleString()}`,
                      fees24h: `$${p.fees24h.toLocaleString()}`,
                    })),
                  };
                }
              } catch (error) {
                const msg = error instanceof Error ? error.message : "Pool search failed";
                result = { error: msg };
              }
              break;
            }

            case "get_user_positions": {
              try {
                const positions = await getUserPositionsForPool(walletAddress);

                if (positions.length === 0) {
                  result = { message: "You have no positions in this pool." };
                } else {
                  // Enrich positions with pool details
                  const enriched = [];
                  const poolCache = new Map<string, Awaited<ReturnType<typeof getPoolDetails>>>();
                  for (const pos of positions) {
                    if (!poolCache.has(pos.poolAddress)) {
                      poolCache.set(pos.poolAddress, await getPoolDetails(pos.poolAddress));
                    }
                    const pool = poolCache.get(pos.poolAddress);
                    // Format raw amounts using token decimals
                    const xDecimals = pool?.tokenXDecimals ?? 6;
                    const yDecimals = pool?.tokenYDecimals ?? 9;
                    const xAmount = Number(pos.totalXAmount) / 10 ** xDecimals;
                    const yAmount = Number(pos.totalYAmount) / 10 ** yDecimals;

                    enriched.push({
                      poolAddress: pos.poolAddress,
                      poolName: pool?.name ?? "Unknown",
                      positionAddress: pos.positionAddress,
                      binRange: `${pos.minBinId} to ${pos.maxBinId}`,
                      tokenXSymbol: pool?.tokenXSymbol ?? "?",
                      tokenYSymbol: pool?.tokenYSymbol ?? "?",
                      tokenXAmount: xAmount.toFixed(Math.min(xDecimals, 6)),
                      tokenYAmount: yAmount.toFixed(Math.min(yDecimals, 6)),
                      currentPrice: pool?.currentPrice ?? 0,
                      tvl: pool ? `$${pool.tvl.toLocaleString()}` : "?",
                    });
                  }
                  result = { positions: enriched };
                }
              } catch (error) {
                const msg = error instanceof Error ? error.message : "Failed to fetch positions";
                result = { error: msg };
              }
              break;
            }

            case "add_liquidity": {
              const args = JSON.parse(toolCall.function.arguments);
              const { poolAddress, depositToken, depositAmount } = args;

              try {
                const pool = await getPoolDetails(poolAddress);
                if (!pool) {
                  result = { error: "Pool not found." };
                  break;
                }

                // Determine which side the deposit token is on
                const depositUpper = (depositToken as string).toUpperCase();
                const isTokenX = pool.tokenXSymbol.toUpperCase() === depositUpper;
                const isTokenY = pool.tokenYSymbol.toUpperCase() === depositUpper;

                if (!isTokenX && !isTokenY) {
                  result = { error: `Token ${depositToken} is not in this pool. This pool has ${pool.tokenXSymbol} and ${pool.tokenYSymbol}.` };
                  break;
                }

                // Calculate the other side amount using the pool's current price
                // currentPrice = tokenX price in terms of tokenY (e.g. 85 SOL/USDC means 1 SOL = 85 USDC)
                let amountX: number;
                let amountY: number;

                if (isTokenX) {
                  amountX = depositAmount;
                  amountY = depositAmount * pool.currentPrice;
                } else {
                  amountY = depositAmount;
                  amountX = depositAmount / pool.currentPrice;
                }

                const txResult = await buildAddLiquidityTx(
                  poolAddress,
                  walletAddress,
                  amountX,
                  amountY,
                  pool.tokenXDecimals,
                  pool.tokenYDecimals,
                );

                pendingAction = {
                  type: "addLiquidity",
                  transactions: txResult.transactions,
                  poolAddress,
                  positionAddress: txResult.positionAddress,
                  poolName: pool.name,
                  amountX,
                  amountY,
                  tokenXSymbol: pool.tokenXSymbol,
                  tokenYSymbol: pool.tokenYSymbol,
                };

                result = {
                  success: true,
                  message: `Liquidity deposit prepared for ${pool.name}: ${amountX.toFixed(6)} ${pool.tokenXSymbol} + ${amountY.toFixed(6)} ${pool.tokenYSymbol}. Transaction ready for user to sign and confirm.`,
                  positionAddress: txResult.positionAddress,
                };
              } catch (error) {
                const msg = error instanceof Error ? error.message : "Add liquidity failed";
                result = { error: msg };
              }
              break;
            }

            case "remove_liquidity": {
              const args = JSON.parse(toolCall.function.arguments);
              const { poolAddress, positionAddress, percentage } = args;
              const bps = Math.min(Math.max(Math.round((percentage ?? 100) * 100), 100), 10000);

              try {
                const txResult = await buildRemoveLiquidityTx(
                  poolAddress,
                  walletAddress,
                  positionAddress,
                  bps,
                  bps === 10000, // close position if removing 100%
                );

                pendingAction = {
                  type: "removeLiquidity",
                  transactions: txResult.transactions,
                  poolAddress,
                  positionAddress,
                };

                result = {
                  success: true,
                  message: `Liquidity removal prepared: ${percentage ?? 100}% from position ${positionAddress.slice(0, 8)}... Transaction ready for user to sign and confirm.`,
                };
              } catch (error) {
                const msg = error instanceof Error ? error.message : "Remove liquidity failed";
                result = { error: msg };
              }
              break;
            }

            default:
              result = { error: `Unknown tool: ${toolCall.function.name}` };
          }
        }

        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: JSON.stringify(result),
        });
      }

      const loopParams: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
        model: MODEL,
        messages,
      };
      if (walletAddress) {
        loopParams.tools = tools;
      }
      response = await openai.chat.completions.create(loopParams);

      choice = response.choices[0];
    }

    const assistantMessage = choice.message.content || "I'm not sure how to help with that.";

    const chatResponse: ChatResponse = { message: assistantMessage };
    if (pendingAction) {
      chatResponse.action = pendingAction;
    }

    return NextResponse.json(chatResponse);
  } catch (error) {
    console.error("Chat API error:", error);
    return NextResponse.json(
      { error: "Something went wrong. Please try again." },
      { status: 500 }
    );
  }
}
