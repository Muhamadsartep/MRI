import { Modal } from "../../components/Modal";
import { AccountingSummaryView } from "../admin/AccountingSummaryView";

/** Staff "Daily Shift Summary": the server only ever returns today's cases to staff. */
export function ShiftSummaryModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Daily Shift Summary" onClose={onClose} widthClass="max-w-5xl">
      <AccountingSummaryView mode="staff" />
    </Modal>
  );
}
