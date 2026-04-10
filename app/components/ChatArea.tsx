"use client";

import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { usePrivy } from "@privy-io/react-auth";
import { useWallets as useSolanaWallets, useSignTransaction } from "@privy-io/react-auth/solana";
import Markdown from "react-markdown";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  action?: MessageAction;
}

interface SwapAction {
  type: "swap";
  transaction: string;
  requestId: string;
  inputToken: string;
  outputToken: string;
  amount: number;
  estimatedOutput: string | null;
  cancelled?: boolean;
}

interface AddLiquidityAction {
  type: "addLiquidity";
  transactions: string[];
  poolAddress: string;
  positionAddress: string;
  poolName: string;
  amountX: number;
  amountY: number;
  tokenXSymbol: string;
  tokenYSymbol: string;
  cancelled?: boolean;
}

interface RemoveLiquidityAction {
  type: "removeLiquidity";
  transactions: string[];
  poolAddress: string;
  positionAddress: string;
  cancelled?: boolean;
}

type MessageAction = SwapAction | AddLiquidityAction | RemoveLiquidityAction;

const suggestedPrompts = [
  "What is my wallet address?",
  "Show my SOL balance",
  "Show all my token holdings",
  "What's the price of SOL?",
  "Swap 0.1 SOL for USDC",
  "Search Meteora pools for SOL-USDC",
  "Show my Meteora LP positions",
];

export default function ChatArea() {
  const { ready, authenticated, login, user } = usePrivy();
  const { wallets: solanaWallets } = useSolanaWallets();
  const { signTransaction } = useSignTransaction();
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [actionPending, setActionPending] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Solana wallet from Privy's Solana-specific hook
  const solanaSignerWallet = solanaWallets[0] ?? null;
  const solanaWalletAddress = useMemo(() => {
    if (solanaSignerWallet) return solanaSignerWallet.address;

    // Fallback: check user.linkedAccounts
    if (user?.linkedAccounts) {
      const solanaAccount = user.linkedAccounts.find(
        (a) =>
          a.type === "wallet" &&
          "chainType" in a &&
          (a as { chainType: string }).chainType === "solana"
      );
      if (solanaAccount && "address" in solanaAccount) {
        return (solanaAccount as { address: string }).address;
      }
    }

    if (user?.wallet?.chainType === "solana") return user.wallet.address;
    return null;
  }, [solanaSignerWallet, user]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSwapConfirm = useCallback(
    async (msg: Message) => {
      if (!msg.action || msg.action.type !== "swap" || !solanaSignerWallet) return;

      setActionPending(msg.id);

      try {
        // Deserialize the transaction
        const txBytes = Uint8Array.from(atob(msg.action.transaction), (c) =>
          c.charCodeAt(0)
        );

        // Sign with Privy wallet
        const { signedTransaction } = await signTransaction({
          transaction: txBytes,
          wallet: solanaSignerWallet,
        });

        // Encode signed transaction
        const signedBase64 = btoa(
          String.fromCharCode(...signedTransaction)
        );

        // Execute via our API
        const res = await fetch("/api/swap/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            signedTransaction: signedBase64,
            requestId: msg.action.requestId,
          }),
        });

        const result = await res.json();

        const statusMsg: Message = {
          id: Date.now().toString(),
          role: "assistant",
          content:
            result.status === "Success"
              ? `Swap successful! [View on Solscan](https://solscan.io/tx/${result.signature})`
              : `Swap failed: ${result.error || result.status}`,
        };

        setMessages((prev) => [...prev, statusMsg]);
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : "Swap signing failed";
        setMessages((prev) => [
          ...prev,
          {
            id: Date.now().toString(),
            role: "assistant",
            content: `Swap cancelled or failed: ${errMsg}`,
          },
        ]);
      } finally {
        setActionPending(null);
      }
    },
    [solanaSignerWallet, signTransaction]
  );

  const handleLiquidityConfirm = useCallback(
    async (msg: Message) => {
      if (!msg.action || !solanaSignerWallet) return;
      if (msg.action.type !== "addLiquidity" && msg.action.type !== "removeLiquidity") return;

      setActionPending(msg.id);
      const actionType = msg.action.type === "addLiquidity" ? "Liquidity deposit" : "Liquidity removal";

      try {
        const signedTxs: string[] = [];

        for (const txBase64 of msg.action.transactions) {
          // Deserialize each transaction
          const txBytes = Uint8Array.from(atob(txBase64), (c) =>
            c.charCodeAt(0)
          );

          // Sign with Privy wallet
          const { signedTransaction } = await signTransaction({
            transaction: txBytes,
            wallet: solanaSignerWallet,
          });

          // Encode signed transaction
          const signedBase64 = btoa(
            String.fromCharCode(...signedTransaction)
          );
          signedTxs.push(signedBase64);
        }

        // Execute via Meteora execute API
        const res = await fetch("/api/meteora/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ signedTransactions: signedTxs }),
        });

        const result = await res.json();

        const statusMsg: Message = {
          id: Date.now().toString(),
          role: "assistant",
          content:
            result.status === "Success"
              ? `${actionType} successful! [View on Solscan](https://solscan.io/tx/${result.signatures[0]})`
              : `${actionType} failed: ${result.error || result.status}`,
        };

        setMessages((prev) => [...prev, statusMsg]);
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : `${actionType} signing failed`;
        setMessages((prev) => [
          ...prev,
          {
            id: Date.now().toString(),
            role: "assistant",
            content: `${actionType} cancelled or failed: ${errMsg}`,
          },
        ]);
      } finally {
        setActionPending(null);
      }
    },
    [solanaSignerWallet, signTransaction]
  );

  const handleActionCancel = useCallback((msgId: string, actionType: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId && m.action
          ? { ...m, action: { ...m.action, cancelled: true } as MessageAction }
          : m
      )
    );
    const label = actionType === "swap" ? "Swap" : "Liquidity operation";
    setMessages((prev) => [
      ...prev,
      {
        id: Date.now().toString(),
        role: "assistant",
        content: `${label} cancelled.`,
      },
    ]);
  }, []);

  const handleSend = async (text?: string) => {
    const content = text || input;
    if (!content.trim() || isLoading) return;

    const userMsg: Message = {
      id: Date.now().toString(),
      role: "user",
      content,
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setIsLoading(true);

    try {
      const history = messages.map((m) => ({
        role: m.role,
        content: m.content,
      }));

      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: content,
          walletAddress: solanaWalletAddress,
          history,
        }),
      });

      const data = await res.json();

      const assistantMsg: Message = {
        id: (Date.now() + 1).toString(),
        role: "assistant",
        content: data.message || data.error || "Something went wrong.",
        action: data.action || undefined,
      };

      setMessages((prev) => [...prev, assistantMsg]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: (Date.now() + 1).toString(),
          role: "assistant",
          content: "Sorry, something went wrong. Please try again.",
        },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  if (!ready) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="animate-pulse text-zinc-500">Loading...</div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col h-full">
      {/* Header */}
      <header className="flex items-center justify-between px-6 py-3 border-b border-white/10">
        <div />
        {!authenticated ? (
          <button
            onClick={login}
            className="px-4 py-1.5 text-sm bg-violet-600 hover:bg-violet-500 rounded-lg transition-colors"
          >
            Login
          </button>
        ) : (
          <div className="flex items-center gap-3">
            {solanaWalletAddress && (
              <button
                onClick={() => {
                  navigator.clipboard.writeText(solanaWalletAddress);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
                className="flex items-center gap-1.5 text-xs text-zinc-500 hover:text-zinc-300 font-mono transition-colors"
                title="Copy address"
              >
                {solanaWalletAddress.slice(0, 4)}...
                {solanaWalletAddress.slice(-4)}
                {copied ? (
                  <svg className="w-3.5 h-3.5 text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                  </svg>
                ) : (
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                  </svg>
                )}
              </button>
            )}
            <div className="w-2 h-2 rounded-full bg-green-500" />
          </div>
        )}
      </header>

      {/* Messages / Welcome */}
      <div className="flex-1 overflow-y-auto px-6 py-8">
        {messages.length === 0 ? (
          <div className="max-w-2xl mx-auto">
            <h2 className="text-lg text-zinc-400 mb-6">Try an example:</h2>
            <div className="space-y-2">
              {suggestedPrompts.map((prompt) => (
                <button
                  key={prompt}
                  onClick={() => handleSend(prompt)}
                  className="block w-full text-left px-4 py-2.5 text-sm text-violet-400 hover:text-violet-300 hover:bg-white/5 rounded-lg transition-colors"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="max-w-2xl mx-auto space-y-4">
            {messages.map((msg) => (
              <div key={msg.id}>
                <div
                  className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[80%] px-4 py-2.5 rounded-2xl text-sm overflow-hidden break-words ${
                      msg.role === "user"
                        ? "bg-violet-600 text-white"
                        : "bg-zinc-800 text-zinc-200"
                    }`}
                  >
                    {msg.role === "assistant" ? (
                      <Markdown
                        components={{
                          p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
                          strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
                          ul: ({ children }) => <ul className="list-disc ml-4 mb-2">{children}</ul>,
                          ol: ({ children }) => <ol className="list-decimal ml-4 mb-2">{children}</ol>,
                          li: ({ children }) => <li className="mb-0.5">{children}</li>,
                          a: ({ href, children }) => (
                            <a href={href} target="_blank" rel="noopener noreferrer" className="text-violet-400 hover:text-violet-300 underline break-all">{children}</a>
                          ),
                          code: ({ children }) => (
                            <code className="bg-zinc-700 px-1 py-0.5 rounded text-xs break-all">{children}</code>
                          ),
                        }}
                      >
                        {msg.content}
                      </Markdown>
                    ) : (
                      msg.content
                    )}
                  </div>
                </div>
                {/* Swap confirmation buttons */}
                {msg.action?.type === "swap" && !msg.action.cancelled && (
                  <div className="flex items-center gap-2 mt-2">
                    <button
                      onClick={() => handleSwapConfirm(msg)}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-green-600 hover:bg-green-500 disabled:bg-green-800 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      {actionPending === msg.id
                        ? "Signing..."
                        : `Confirm: ${msg.action.amount} ${msg.action.inputToken}${msg.action.estimatedOutput ? ` → ~${msg.action.estimatedOutput} ${msg.action.outputToken}` : ` → ${msg.action.outputToken}`}`}
                    </button>
                    <button
                      onClick={() => handleActionCancel(msg.id, "swap")}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {/* Add Liquidity confirmation buttons */}
                {msg.action?.type === "addLiquidity" && !msg.action.cancelled && (
                  <div className="flex items-center gap-2 mt-2">
                    <button
                      onClick={() => handleLiquidityConfirm(msg)}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-emerald-600 hover:bg-emerald-500 disabled:bg-emerald-800 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      {actionPending === msg.id
                        ? "Signing..."
                        : `Add Liquidity: ${Number(msg.action.amountX).toPrecision(6)} ${msg.action.tokenXSymbol} + ${Number(msg.action.amountY).toPrecision(6)} ${msg.action.tokenYSymbol}`}
                    </button>
                    <button
                      onClick={() => handleActionCancel(msg.id, "addLiquidity")}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {/* Remove Liquidity confirmation buttons */}
                {msg.action?.type === "removeLiquidity" && !msg.action.cancelled && (
                  <div className="flex items-center gap-2 mt-2">
                    <button
                      onClick={() => handleLiquidityConfirm(msg)}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-orange-600 hover:bg-orange-500 disabled:bg-orange-800 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      {actionPending === msg.id
                        ? "Signing..."
                        : "Confirm: Remove Liquidity"}
                    </button>
                    <button
                      onClick={() => handleActionCancel(msg.id, "removeLiquidity")}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            ))}
            {isLoading && (
              <div className="flex justify-start">
                <div className="bg-zinc-800 text-zinc-200 px-4 py-2.5 rounded-2xl text-sm">
                  <span className="inline-flex gap-1">
                    <span className="animate-bounce">.</span>
                    <span className="animate-bounce [animation-delay:0.1s]">.</span>
                    <span className="animate-bounce [animation-delay:0.2s]">.</span>
                  </span>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>
        )}
      </div>

      {/* Input */}
      <div className="px-6 pb-6">
        <div className="max-w-2xl mx-auto">
          <div className="flex items-center gap-2 bg-zinc-800/50 border border-white/10 rounded-xl px-4 py-3">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSend()}
              placeholder={
                authenticated
                  ? "Ask me anything about crypto..."
                  : "Login to get started..."
              }
              disabled={!authenticated || isLoading}
              className="flex-1 bg-transparent outline-none text-sm text-white placeholder-zinc-500"
            />
            <button
              onClick={() => handleSend()}
              disabled={!authenticated || !input.trim() || isLoading}
              className="p-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >
              <svg
                className="w-4 h-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M5 12h14m-7-7l7 7-7 7"
                />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
