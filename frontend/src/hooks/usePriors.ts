import { useCallback, useEffect, useState } from "react";
import { getErrorMessage, listPriors } from "../lib/api";
import type { CaseRecord } from "../types/case";

interface UsePriors {
  priors: CaseRecord[];
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/** Earlier studies of the same patient (server-side match on patient code, or name + phone). */
export function usePriors(caseId: string): UsePriors {
  const [state, setState] = useState<{ forId: string; priors: CaseRecord[]; error: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((a) => a + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    listPriors(caseId, { silent: true, signal: controller.signal })
      .then((priors) => {
        if (!controller.signal.aborted) setState({ forId: caseId, priors, error: null });
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setState({ forId: caseId, priors: [], error: getErrorMessage(err) });
      });
    return () => {
      controller.abort();
    };
  }, [caseId, attempt]);

  const ready = state !== null && state.forId === caseId;
  return { priors: ready ? state.priors : [], loading: !ready, error: ready ? state.error : null, reload };
}
