import { Component, type ReactNode } from "react";

/** A failed lazy import is cached by React; reload the document to retry the deployed chunk. */
export class RouteLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="mx-auto max-w-md space-y-3 px-4 py-10 text-sm" role="alert">
        <p>This page could not be opened.</p>
        <button
          type="button"
          className="rounded-md bg-primary px-3 py-1.5 font-medium text-white hover:bg-primary-hover"
          onClick={() => window.location.reload()}
        >
          Reload page
        </button>
      </div>
    );
  }
}
