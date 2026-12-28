"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { CardAction } from "./confirm-card";
import type { ProposalState } from "@/lib/fitan/proposal";
import type { BudgetView, MessageView, OperationCard, StartError, StreamEvent, ThreadView, Viewing } from "@/lib/fitan/types";

type RunOperation = OperationCard & { runId: string };

export interface ActiveRun {
  /** 受け付けられるまで null */
  runId: string | null;
  startedAt: number;
  steps: string[];
  text: string;
  stopping: boolean;
}

export interface AskArgs {
  text: string;
  viewing: Viewing | null;
  viewingLabel: string;
  screen: string;
  path: string;
  /** 時間切れで止まった頼みを、続きから */
  resumeRunId?: string;
}

const POLL_MS = 3_000;
const OFFLINE = "つながりませんでした。電波を確かめて、もう一度頼んでください";

async function readError(res: Response): Promise<StartError> {
  try {
    const body = (await res.json()) as Partial<StartError>;
    if (body.error) return body as StartError;
  } catch {
    // JSON でない返事 (タイムアウトなど)
  }
  return { code: "input", error: "うまくいきませんでした。もう一度試してください" };
}

/**
 * 会話の状態。レイアウトにあるペーンが 1 つだけ持つので、画面を移っても・ペーンを閉じても続く。
 * ふだんはサーバーが流す文を受け取り、線が切れたときだけ 3 秒おきに DB の途中経過を聞く。
 */
export function useFitanChat() {
  const router = useRouter();
  const [loaded, setLoaded] = useState(false);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageView[]>([]);
  const [operations, setOperations] = useState<RunOperation[]>([]);
  const [run, setRun] = useState<ActiveRun | null>(null);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [budget, setBudget] = useState<BudgetView | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busy = useRef(false);
  const loading = useRef(false);

  /** fetch で変えた後なので、いまの画面を読み直す */
  const refreshScreen = useCallback(() => router.refresh(), [router]);

  const applyThread = useCallback((v: ThreadView) => {
    setThreadId(v.threadId);
    setMessages(v.messages);
    setOperations(v.operations);
    setBudget(v.budget);
    if (v.run && v.run.status !== "running" && v.run.error) setFailed({ [v.run.id]: v.run.error });
  }, []);

  /** 線が切れた・開き直したとき。終わるまで DB の途中経過を聞く */
  const follow = useCallback(
    async (id: string | null) => {
      for (;;) {
        try {
          const res = await fetch(`/api/fitan/thread${id ? `?id=${id}` : ""}`);
          if (!res.ok) {
            setNotice((await readError(res)).error);
            break;
          }
          const v = (await res.json()) as ThreadView;
          applyThread(v);
          if (v.run?.status !== "running") {
            if (busy.current && v.operations.some((o) => o.runId === v.run?.id)) refreshScreen();
            break;
          }
          const r = v.run;
          busy.current = true;
          setRun((cur) => ({ runId: r.id, startedAt: Date.parse(r.createdAt), steps: r.steps, text: "", stopping: cur?.stopping ?? false }));
        } catch {
          setNotice(OFFLINE);
        }
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
      busy.current = false;
      setRun(null);
    },
    [applyThread, refreshScreen],
  );

  /** はじめて開いたときに 1 回だけ、直近の会話を読む */
  const load = useCallback((id: string | null = null) => {
    if (loading.current || busy.current) return;
    loading.current = true;
    void follow(id).finally(() => setLoaded(true));
  }, [follow]);

  const ask = useCallback(
    async (a: AskArgs): Promise<boolean> => {
      if (busy.current) return false;
      busy.current = true;
      setNotice(null);
      const localId = `local-${Date.now()}`;
      setMessages((m) => [...m, { id: localId, role: "user", text: a.text, createdAt: new Date().toISOString(), runId: null, viewing: a.viewingLabel, screen: a.screen }]);
      setRun({ runId: null, startedAt: Date.now(), steps: ["頼んでいます"], text: "", stopping: false });
      const giveUp = (message: string) => {
        setMessages((m) => m.filter((x) => x.id !== localId));
        setNotice(message);
        setRun(null);
        busy.current = false;
        return false;
      };

      let thread = threadId;
      let runId: string | null = null;
      let finished = false;
      let changed = false;
      const handle = (e: StreamEvent) => {
        switch (e.t) {
          case "start":
            thread = e.threadId;
            runId = e.runId;
            setThreadId(e.threadId);
            setMessages((m) => m.map((x) => (x.id === localId ? { ...x, runId: e.runId, viewing: e.viewing } : x)));
            setRun((r) => r && { ...r, runId: e.runId, steps: [] });
            break;
          case "step":
            setRun((r) => r && { ...r, steps: [...r.steps, e.label] });
            break;
          case "text":
            setRun((r) => r && { ...r, text: r.text + e.delta });
            break;
          case "clear":
            setRun((r) => r && { ...r, text: "" });
            break;
          case "op":
            changed = true;
            setOperations((o) => [...o, { ...e.card, runId: runId ?? "" }]);
            break;
          case "done": {
            finished = true;
            const id = runId ?? localId;
            setMessages((m) => [...m, { id: `${id}-reply`, role: "assistant", text: e.text, createdAt: new Date().toISOString(), runId: id, found: e.found, choices: e.choices, proposals: e.proposals, resumable: e.resumable }]);
            if (e.error) setFailed((f) => ({ ...f, [id]: e.error! }));
            setBudget(e.budget);
          }
        }
      };

      try {
        const res = await fetch("/api/fitan/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ threadId, text: a.text, viewing: a.viewing, path: a.path, resumeRunId: a.resumeRunId }),
        });
        if (!res.ok || !res.body) {
          const err = await readError(res);
          if (err.code === "budget_write") setBudget((b) => (b ? { ...b, writeExhausted: true } : b));
          if (err.code === "budget") setBudget((b) => (b ? { ...b, exhausted: true, writeExhausted: true, percent: 100 } : b));
          return giveUp(err.error);
        }
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let rest = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          rest += value;
          const lines = rest.split("\n");
          rest = lines.pop()!;
          for (const line of lines) if (line) handle(JSON.parse(line) as StreamEvent);
        }
      } catch {
        // 受け付けた後に切れたのなら、サーバーは続けている。下で聞き直す
        if (!runId) return giveUp(OFFLINE);
      }
      if (!finished) {
        void follow(thread);
        return true;
      }
      setRun(null);
      busy.current = false;
      if (changed) refreshScreen();
      return true;
    },
    [threadId, follow, refreshScreen],
  );

  const stop = useCallback(async () => {
    const id = run?.runId;
    if (!id) return;
    setRun((r) => r && { ...r, stopping: true });
    await fetch("/api/fitan/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId: id }) }).catch(() => {
      setRun((r) => r && { ...r, stopping: false });
      setNotice(OFFLINE);
    });
  }, [run?.runId]);

  /** 戻せたら null、戻せなければ理由 */
  const undo = useCallback(
    async (operationId: string): Promise<string | null> => {
      try {
        const res = await fetch("/api/fitan/undo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operationId }) });
        if (!res.ok) return (await readError(res)).error;
        const { card } = (await res.json()) as { card: OperationCard };
        setOperations((o) => o.map((x) => (x.id === card.id ? { ...x, ...card } : x)));
        refreshScreen();
        return null;
      } catch {
        return OFFLINE;
      }
    },
    [refreshScreen],
  );

  /** 確認カードのボタン。返ってきたカードで置き換える (続けて出したカードは後ろに足す) */
  const actOnCard = useCallback(
    async (operationId: string, action: CardAction, allowed: string[] = []): Promise<string | null> => {
      const put = (card: OperationCard) =>
        setOperations((o) => {
          const from = o.find((x) => x.id === operationId);
          const next = { ...card, runId: from?.runId ?? "" };
          return o.some((x) => x.id === card.id) ? o.map((x) => (x.id === card.id ? next : x)) : [...o, next];
        });
      try {
        const res = await fetch("/api/fitan/confirm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operationId, action, allowed }) });
        if (!res.ok) return (await readError(res)).error;
        const { card } = (await res.json()) as { card: OperationCard };
        put(card);
        if (action === "run") refreshScreen();
        return null;
      } catch {
        // 押したあとで切れた。実行できたかはサーバーしか知らないので、今の状態を聞き直す
        const v = await fetch(`/api/fitan/thread${threadId ? `?id=${threadId}` : ""}`).then((r) => (r.ok ? (r.json() as Promise<ThreadView>) : null), () => null);
        if (v) setOperations(v.operations);
        return v ? "返事が途中で切れました。上のカードが今の状態です" : "つながりませんでした。実行できたかは、開き直して確かめてください";
      }
    },
    [threadId, refreshScreen],
  );

  /** 案を入れた・入れない・戻した。画面はすぐ変え、記録は後から */
  const markProposal = useCallback((runId: string, n: number, state: ProposalState, applied?: string) => {
    setMessages((m) =>
      m.map((x) =>
        x.runId === runId && x.proposals
          ? { ...x, proposals: { ...x.proposals, items: x.proposals.items.map((p) => (p.n === n ? { ...p, state, applied } : p)) } }
          : x,
      ),
    );
    void fetch("/api/fitan/proposal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId, n, state, applied }) })
      .then((r) => r.ok, () => false)
      .then((ok) => {
        if (!ok) setNotice("提案の印を残せませんでした。本文はそのままです。画面を開き直すと、この案がもう一度「入れる前」に見えます");
      });
  }, []);

  const startNew = useCallback(() => {
    if (busy.current) return;
    setThreadId(null);
    setMessages([]);
    setOperations([]);
    setFailed({});
    setNotice(null);
  }, []);

  return { loaded, load, messages, operations, run, failed, budget, notice, ask, stop, undo, actOnCard, startNew, markProposal };
}

/** 頼んでからの秒数。動いている間だけ 1 秒ごとに描き直す */
export function useElapsed(startedAt: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [startedAt]);
  return startedAt === null ? 0 : Math.max(0, Math.floor((now - startedAt) / 1_000));
}
