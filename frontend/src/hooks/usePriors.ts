import { useEffect, useState } from "react";
import { getErrorMessage, listPriors } from "../lib/api";
import type { CaseRecord } from "../types/case";

interface UsePriors {
  priors: CaseRecord[];
  loading: boolean;
  error: string | null;
}

/** Earlier studies of the same patient (server-side match on patient code, or name + phone). */
export function usePriors(caseId: string): UsePriors {
  const [state, setState] = useState<{ forId: string; priors: CaseRecord[]; error: string | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    listPriors(caseId, { silent: true })
      .then((priors) => {
        if (!cancelled) setState({ forId: caseId, priors, error: null });
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ forId: caseId, priors: [], error: getErrorMessage(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [caseId]);

  const ready = state !== null && state.forId === caseId;
  return { priors: ready ? state.priors : [], loading: !ready, error: ready ? state.error : null };
}
