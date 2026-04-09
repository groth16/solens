import { NextRequest, NextResponse } from "next/server";
import OpenAI from "openai";
import { getSOLBalance, getTokenAccounts, getWalletOverview } from "@/app/lib/solana";
import { getTokenPrices, resolveTokenMint, getSwapOrder, getDecimals } from "@/app/lib/jupiter";

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";

const SYSTEM_PROMPT = `You are Solens, a friendly and knowledgeable AI crypto assistant on Solana. You help users understand their wallet, assets, and the Solana ecosystem.

When users ask about their wallet or assets, use the available tools to fetch real-time data. Present information clearly and concisely. Format numbers nicely (e.g. 1.234 SOL). If a user has tokens, list them with their amounts.

You can also help users swap tokens using Jupiter DEX. When a user wants to swap, use the initiate_swap tool. The swap will require their approval before executing.

When showing a swap quote, clearly display:
- What they're swapping (amount + token)
- What they'll receive
- Then tell them to confirm the swap in the UI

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
];

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

// Response type that can include a swap action for the frontend
interface ChatResponse {
  message: string;
  action?: {
    type: "swap";
    transaction: string; // base64 VersionedTransaction
    requestId: string;
    inputToken: string;
    outputToken: string;
    amount: number;
    estimatedOutput: string | null;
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
      ? `${SYSTEM_PROMPT}\n\nThe user's connected Solana wallet address is: ${walletAddress}. You have tools available to fetch their on-chain data and initiate swaps. Always use the tools when the user asks about their wallet, balance, assets, prices, or wants to swap tokens.`
      : `${SYSTEM_PROMPT}\n\nThe user has not connected a wallet yet. If they ask about their wallet, assets, or want to swap, ask them to log in first.`;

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
    let pendingSwapAction: ChatResponse["action"] | undefined;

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
                pendingSwapAction = {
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
    if (pendingSwapAction) {
      chatResponse.action = pendingSwapAction;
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
