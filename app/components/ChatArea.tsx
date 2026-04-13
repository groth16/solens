"use client";

import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { usePrivy } from "@privy-io/react-auth";
import { useWallets as useSolanaWallets, useSignTransaction } from "@privy-io/react-auth/solana";
import Markdown from "react-markdown";

interface QuickReply {
  label: string;
  prompt: string;
}

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  action?: MessageAction;
  quickReplies?: QuickReply[];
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

interface LaunchTokenAction {
  type: "launchToken";
  transactions: string[];
  tokenName: string;
  tokenSymbol: string;
  tokenMint: string;
  launchParams?: {
    ipfs: string;
    configKey: string;
    initialBuyLamports: number;
  };
  cancelled?: boolean;
}

interface ClaimFeesAction {
  type: "claimFees";
  transactions: string[];
  tokenMint: string;
  cancelled?: boolean;
}

interface PredictionOrderAction {
  type: "predictionOrder";
  transaction: string; // base64
  marketId: string;
  side: "YES" | "NO";
  amountUsd: number;
  contracts: string;
  orderPubkey: string;
  marketTitle: string;
  cancelled?: boolean;
}

interface SellPredictionAction {
  type: "sellPrediction";
  transaction: string; // base64
  positionPubkey: string;
  marketTitle: string;
  cancelled?: boolean;
}

interface ClaimPredictionAction {
  type: "claimPrediction";
  transaction: string; // base64
  positionPubkey: string;
  payoutUsd: string;
  marketTitle: string;
  cancelled?: boolean;
}

interface BuyNFTAction {
  type: "buyNFT";
  transaction: string; // base64
  tokenMint: string;
  price: number;
  nftName: string;
  cancelled?: boolean;
}

interface ListNFTAction {
  type: "listNFT";
  transaction: string; // base64
  tokenMint: string;
  price: number;
  nftName: string;
  cancelled?: boolean;
}

type MessageAction = SwapAction | AddLiquidityAction | RemoveLiquidityAction | LaunchTokenAction | ClaimFeesAction | PredictionOrderAction | SellPredictionAction | ClaimPredictionAction | BuyNFTAction | ListNFTAction;

const suggestedPrompts = [
  "What is my wallet address?",
  "Show my SOL balance",
  "Show all my token holdings",
  "What's the price of SOL?",
  "Swap 0.1 SOL for USDC",
  "Search Meteora pools for SOL-USDC",
  "Show trending crypto prediction markets",
  "Show my NFTs",
  "Show me Mad Lads NFT collection",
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
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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

  const handleMultiTxConfirm = useCallback(
    async (msg: Message) => {
      if (!msg.action || !solanaSignerWallet) return;
      const type = msg.action.type;
      if (type !== "addLiquidity" && type !== "removeLiquidity" && type !== "launchToken" && type !== "claimFees") return;

      setActionPending(msg.id);
      const actionLabels: Record<string, string> = {
        addLiquidity: "Liquidity deposit",
        removeLiquidity: "Liquidity removal",
        launchToken: "Token launch",
        claimFees: "Fee claim",
      };
      const actionType = actionLabels[type];

      try {
        const signedTxs: string[] = [];
        // Bags API returns base58, Meteora returns base64
        const isBase58 = type === "launchToken" || type === "claimFees";

        for (const txEncoded of msg.action.transactions) {
          // Deserialize transaction based on encoding
          let txBytes: Uint8Array;
          if (isBase58) {
            // Base58 decode using byte array arithmetic (no BigInt needed)
            const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
            const bytes: number[] = [0];
            for (const c of txEncoded) {
              const idx = ALPHABET.indexOf(c);
              if (idx === -1) throw new Error("Invalid base58 character");
              let carry = idx;
              for (let j = 0; j < bytes.length; j++) {
                carry += bytes[j] * 58;
                bytes[j] = carry & 0xff;
                carry >>= 8;
              }
              while (carry > 0) {
                bytes.push(carry & 0xff);
                carry >>= 8;
              }
            }
            // Handle leading zeros
            for (const c of txEncoded) {
              if (c === "1") bytes.push(0);
              else break;
            }
            txBytes = new Uint8Array(bytes.reverse());
          } else {
            txBytes = Uint8Array.from(atob(txEncoded), (c) => c.charCodeAt(0));
          }

          // Sign with Privy wallet
          const { signedTransaction } = await signTransaction({
            transaction: txBytes,
            wallet: solanaSignerWallet,
          });

          // Encode signed transaction as base64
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

  const handleLaunchConfirm = useCallback(
    async (msg: Message) => {
      if (!msg.action || msg.action.type !== "launchToken" || !solanaSignerWallet) return;

      setActionPending(msg.id);

      try {
        // Phase 1: Sign fee config transactions
        const signedFeeConfigTxs: string[] = [];

        for (const txEncoded of msg.action.transactions) {
          // Base58 decode
          const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
          const bytes: number[] = [0];
          for (const c of txEncoded) {
            const idx = ALPHABET.indexOf(c);
            if (idx === -1) throw new Error("Invalid base58 character");
            let carry = idx;
            for (let j = 0; j < bytes.length; j++) {
              carry += bytes[j] * 58;
              bytes[j] = carry & 0xff;
              carry >>= 8;
            }
            while (carry > 0) {
              bytes.push(carry & 0xff);
              carry >>= 8;
            }
          }
          for (const c of txEncoded) {
            if (c === "1") bytes.push(0);
            else break;
          }
          const txBytes = new Uint8Array(bytes.reverse());

          const { signedTransaction } = await signTransaction({
            transaction: txBytes,
            wallet: solanaSignerWallet,
          });

          signedFeeConfigTxs.push(btoa(String.fromCharCode(...signedTransaction)));
        }

        // Phase 2: Send fee config txs on-chain + get launch tx
        setMessages((prev) => [
          ...prev,
          {
            id: Date.now().toString(),
            role: "assistant",
            content: "Fee config signed! Sending on-chain and preparing launch transaction...",
          },
        ]);

        const launchParams = msg.action.launchParams;
        if (!launchParams) throw new Error("Missing launch parameters");

        const launchRes = await fetch("/api/bags/launch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            signedFeeConfigTxs,
            ipfs: launchParams.ipfs,
            tokenMint: msg.action.tokenMint,
            wallet: solanaSignerWallet.address,
            initialBuyLamports: launchParams.initialBuyLamports,
            configKey: launchParams.configKey,
          }),
        });

        const launchData = await launchRes.json();
        if (launchData.status === "Failed") {
          throw new Error(launchData.error || "Failed to create launch transaction");
        }

        // Phase 3: Sign and send the launch transaction
        const launchTxEncoded = launchData.launchTransaction as string;
        // Base58 decode the launch tx
        const ALPHABET2 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
        const lBytes: number[] = [0];
        for (const c of launchTxEncoded) {
          const idx = ALPHABET2.indexOf(c);
          let carry = idx;
          for (let j = 0; j < lBytes.length; j++) {
            carry += lBytes[j] * 58;
            lBytes[j] = carry & 0xff;
            carry >>= 8;
          }
          while (carry > 0) {
            lBytes.push(carry & 0xff);
            carry >>= 8;
          }
        }
        for (const c of launchTxEncoded) {
          if (c === "1") lBytes.push(0);
          else break;
        }
        const launchTxBytes = new Uint8Array(lBytes.reverse());

        const { signedTransaction: signedLaunchTx } = await signTransaction({
          transaction: launchTxBytes,
          wallet: solanaSignerWallet,
        });

        const signedLaunchBase64 = btoa(String.fromCharCode(...signedLaunchTx));

        // Send launch tx
        const execRes = await fetch("/api/meteora/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ signedTransactions: [signedLaunchBase64] }),
        });

        const execResult = await execRes.json();

        const statusMsg: Message = {
          id: Date.now().toString(),
          role: "assistant",
          content:
            execResult.status === "Success"
              ? `Token launched successfully! [View on Solscan](https://solscan.io/tx/${execResult.signatures[0]})\n\nToken Mint: ${msg.action.tokenMint}`
              : `Token launch failed: ${execResult.error || execResult.status}`,
        };

        setMessages((prev) => [...prev, statusMsg]);
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : "Token launch failed";
        setMessages((prev) => [
          ...prev,
          {
            id: Date.now().toString(),
            role: "assistant",
            content: `Token launch cancelled or failed: ${errMsg}`,
          },
        ]);
      } finally {
        setActionPending(null);
      }
    },
    [solanaSignerWallet, signTransaction]
  );

  const handlePredictionConfirm = useCallback(
    async (msg: Message) => {
      if (!msg.action || !solanaSignerWallet) return;
      const type = msg.action.type;
      if (type !== "predictionOrder" && type !== "sellPrediction" && type !== "claimPrediction") return;

      setActionPending(msg.id);

      const actionLabels: Record<string, string> = {
        predictionOrder: "Prediction order",
        sellPrediction: "Position sell",
        claimPrediction: "Payout claim",
      };
      const actionType = actionLabels[type];

      try {
        // Prediction API returns base64-encoded transactions
        const txBytes = Uint8Array.from(atob(msg.action.transaction), (c) =>
          c.charCodeAt(0)
        );

        // Sign with Privy wallet
        const { signedTransaction } = await signTransaction({
          transaction: txBytes,
          wallet: solanaSignerWallet,
        });

        // Encode signed transaction as base64
        const signedBase64 = btoa(
          String.fromCharCode(...signedTransaction)
        );

        // Execute via dedicated prediction endpoint (skipPreflight: true, maxRetries: 0)
        const res = await fetch("/api/prediction/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ signedTransaction: signedBase64 }),
        });

        const result = await res.json();

        if (result.status !== "Success") {
          setMessages((prev) => [
            ...prev,
            {
              id: Date.now().toString(),
              role: "assistant",
              content: `${actionType} failed: ${result.error || result.status}`,
            },
          ]);
          return;
        }

        const txLink = `[View on Solscan](https://solscan.io/tx/${result.signature})`;

        // For buy orders, poll the keeper to check if it actually fills
        if (type === "predictionOrder") {
          const action = msg.action as PredictionOrderAction;

          setMessages((prev) => [
            ...prev,
            {
              id: Date.now().toString(),
              role: "assistant",
              content: `Order submitted on-chain! Waiting for keeper to fill your ${action.side} order on "${action.marketTitle}"...`,
            },
          ]);

          // Poll order status
          const statusRes = await fetch("/api/prediction/status", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ orderPubkey: action.orderPubkey }),
          });
          const orderStatus = await statusRes.json();

          const fillMsg: Message = {
            id: (Date.now() + 1).toString(),
            role: "assistant",
            content:
              orderStatus.status === "filled"
                ? `Order filled! Bought ${action.contracts} ${action.side} contracts on "${action.marketTitle}" for $${action.amountUsd.toFixed(2)}. ${txLink}`
                : orderStatus.status === "failed"
                ? `Order failed to fill. The keeper could not match your order. Your USDC has been returned. ${txLink}`
                : `Order is still being processed. Check your positions in a minute. ${txLink}`,
          };

          setMessages((prev) => [...prev, fillMsg]);
          return;
        }

        // For sell/claim, the tx itself is the action
        let successDetail = "";
        if (type === "sellPrediction") {
          const action = msg.action as SellPredictionAction;
          successDetail = `Sold position in "${action.marketTitle}"`;
        } else if (type === "claimPrediction") {
          const action = msg.action as ClaimPredictionAction;
          successDetail = `Claimed $${action.payoutUsd} from "${action.marketTitle}"`;
        }

        setMessages((prev) => [
          ...prev,
          {
            id: Date.now().toString(),
            role: "assistant",
            content: `${actionType} successful! ${successDetail}. ${txLink}`,
          },
        ]);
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

  const handleNFTConfirm = useCallback(
    async (msg: Message) => {
      if (!msg.action || !solanaSignerWallet) return;
      const type = msg.action.type;
      if (type !== "buyNFT" && type !== "listNFT") return;

      setActionPending(msg.id);
      const actionType = type === "buyNFT" ? "NFT purchase" : "NFT listing";

      try {
        const txBytes = Uint8Array.from(atob(msg.action.transaction), (c) =>
          c.charCodeAt(0)
        );

        const { signedTransaction } = await signTransaction({
          transaction: txBytes,
          wallet: solanaSignerWallet,
        });

        const signedBase64 = btoa(String.fromCharCode(...signedTransaction));

        const res = await fetch("/api/meteora/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ signedTransactions: [signedBase64] }),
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
        const errMsg =
          error instanceof Error ? error.message : `${actionType} signing failed`;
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
    const labels: Record<string, string> = {
      swap: "Swap",
      addLiquidity: "Liquidity deposit",
      removeLiquidity: "Liquidity removal",
      launchToken: "Token launch",
      claimFees: "Fee claim",
      predictionOrder: "Prediction order",
      sellPrediction: "Position sell",
      claimPrediction: "Payout claim",
      buyNFT: "NFT purchase",
      listNFT: "NFT listing",
    };
    const label = labels[actionType] || "Operation";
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

    // Clear quick replies from all previous messages
    setMessages((prev) =>
      prev.map((m) => (m.quickReplies ? { ...m, quickReplies: undefined } : m))
    );
    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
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
        quickReplies: data.quickReplies || undefined,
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
                      onClick={() => handleMultiTxConfirm(msg)}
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
                      onClick={() => handleMultiTxConfirm(msg)}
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
                {/* Launch Token confirmation buttons */}
                {msg.action?.type === "launchToken" && !msg.action.cancelled && (
                  <div className="flex items-center gap-2 mt-2">
                    <button
                      onClick={() => handleLaunchConfirm(msg)}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-violet-600 hover:bg-violet-500 disabled:bg-violet-800 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      {actionPending === msg.id
                        ? "Signing..."
                        : `Launch: ${msg.action.tokenName} ($${msg.action.tokenSymbol})`}
                    </button>
                    <button
                      onClick={() => handleActionCancel(msg.id, "launchToken")}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {/* Claim Fees confirmation buttons */}
                {msg.action?.type === "claimFees" && !msg.action.cancelled && (
                  <div className="flex items-center gap-2 mt-2">
                    <button
                      onClick={() => handleMultiTxConfirm(msg)}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-amber-600 hover:bg-amber-500 disabled:bg-amber-800 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      {actionPending === msg.id
                        ? "Signing..."
                        : "Confirm: Claim Fees"}
                    </button>
                    <button
                      onClick={() => handleActionCancel(msg.id, "claimFees")}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {/* Prediction Order confirmation buttons */}
                {msg.action?.type === "predictionOrder" && !msg.action.cancelled && (
                  <div className="flex items-center gap-2 mt-2">
                    <button
                      onClick={() => handlePredictionConfirm(msg)}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-500 disabled:bg-blue-800 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      {actionPending === msg.id
                        ? "Signing..."
                        : `Bet $${msg.action.amountUsd.toFixed(2)} ${msg.action.side} on "${msg.action.marketTitle}"`}
                    </button>
                    <button
                      onClick={() => handleActionCancel(msg.id, "predictionOrder")}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {/* Sell Prediction confirmation buttons */}
                {msg.action?.type === "sellPrediction" && !msg.action.cancelled && (
                  <div className="flex items-center gap-2 mt-2">
                    <button
                      onClick={() => handlePredictionConfirm(msg)}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-rose-600 hover:bg-rose-500 disabled:bg-rose-800 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      {actionPending === msg.id
                        ? "Signing..."
                        : `Sell Position: "${msg.action.marketTitle}"`}
                    </button>
                    <button
                      onClick={() => handleActionCancel(msg.id, "sellPrediction")}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {/* Claim Prediction Payout confirmation buttons */}
                {msg.action?.type === "claimPrediction" && !msg.action.cancelled && (
                  <div className="flex items-center gap-2 mt-2">
                    <button
                      onClick={() => handlePredictionConfirm(msg)}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-teal-600 hover:bg-teal-500 disabled:bg-teal-800 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      {actionPending === msg.id
                        ? "Signing..."
                        : `Claim $${msg.action.payoutUsd} Winnings`}
                    </button>
                    <button
                      onClick={() => handleActionCancel(msg.id, "claimPrediction")}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {/* Buy NFT confirmation buttons */}
                {msg.action?.type === "buyNFT" && !msg.action.cancelled && (
                  <div className="flex items-center gap-2 mt-2">
                    <button
                      onClick={() => handleNFTConfirm(msg)}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-pink-600 hover:bg-pink-500 disabled:bg-pink-800 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      {actionPending === msg.id
                        ? "Signing..."
                        : `Buy "${msg.action.nftName}" for ${msg.action.price} SOL`}
                    </button>
                    <button
                      onClick={() => handleActionCancel(msg.id, "buyNFT")}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {/* List NFT confirmation buttons */}
                {msg.action?.type === "listNFT" && !msg.action.cancelled && (
                  <div className="flex items-center gap-2 mt-2">
                    <button
                      onClick={() => handleNFTConfirm(msg)}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-cyan-600 hover:bg-cyan-500 disabled:bg-cyan-800 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      {actionPending === msg.id
                        ? "Signing..."
                        : `List "${msg.action.nftName}" for ${msg.action.price} SOL`}
                    </button>
                    <button
                      onClick={() => handleActionCancel(msg.id, "listNFT")}
                      disabled={actionPending === msg.id}
                      className="px-4 py-2 text-sm font-medium bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {/* Quick reply buttons */}
                {msg.quickReplies && msg.quickReplies.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2 max-w-[80%]">
                    {msg.quickReplies.map((qr, i) => (
                      <button
                        key={i}
                        onClick={() => handleSend(qr.prompt)}
                        disabled={isLoading}
                        className="px-3 py-1.5 text-xs font-medium bg-white/5 hover:bg-violet-600/20 border border-white/10 hover:border-violet-500/40 text-zinc-300 hover:text-violet-300 rounded-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {qr.label}
                      </button>
                    ))}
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
          <div className="flex items-end gap-2 bg-zinc-800/50 border border-white/10 rounded-xl px-4 py-3">
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                // Auto-resize
                e.target.style.height = "auto";
                e.target.style.height = Math.min(e.target.scrollHeight, 150) + "px";
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder={
                authenticated
                  ? "Ask me anything about crypto... (Shift+Enter for new line)"
                  : "Login to get started..."
              }
              disabled={!authenticated || isLoading}
              rows={1}
              className="flex-1 bg-transparent outline-none text-sm text-white placeholder-zinc-500 resize-none max-h-[150px]"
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
