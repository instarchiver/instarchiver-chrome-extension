import { useSyncExternalStore } from "react";
import {
  Archive,
  ArrowClockwise,
  ArrowSquareOut,
  CheckCircle,
  CircleNotch,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import type { InstagramArchiveStore, UrlArchiveState } from "./store";

const BASE_PILL =
  "inline-flex items-center gap-[8px] rounded-full border font-medium shadow-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function ArchivePill({
  url,
  urlState,
  store,
  compact = false,
}: {
  url: string;
  urlState: UrlArchiveState;
  store: InstagramArchiveStore;
  compact?: boolean;
}) {
  const heightClass = compact
    ? "h-[34px] px-[12px] text-[12px]"
    : "h-[40px] px-[14px] text-[13px]";

  return (
    <>
      {urlState.status === "error" && (
        <div
          role="alert"
          className="flex max-w-[300px] flex-col gap-[8px] rounded-xl border border-border bg-card p-[12px] text-foreground shadow-lg"
        >
          <div className="flex items-start gap-[8px]">
            <WarningCircle
              size={16}
              className="mt-[2px] shrink-0 text-destructive"
              aria-hidden="true"
            />
            <p className="m-0 flex-1 text-xs leading-snug text-destructive">
              {urlState.error}
            </p>
            <button
              type="button"
              onClick={() => store.clearUrlError(url)}
              aria-label="Dismiss error"
              className="inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {urlState.status === "success" ? (
        <div className={`${BASE_PILL} ${heightClass} border-border bg-card text-foreground`}>
          <CheckCircle
            size={compact ? 14 : 16}
            weight="fill"
            className="shrink-0 text-success"
            aria-hidden="true"
          />
          <span>{urlState.created ? "Archived" : "Already archived"}</span>
          <a
            href={urlState.post.postUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-[4px] rounded-md px-[6px] py-[2px] text-xs font-semibold text-accent hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span>View</span>
            <ArrowSquareOut size={13} aria-hidden="true" />
          </a>
        </div>
      ) : urlState.status === "error" ? (
        <button
          type="button"
          onClick={() => void store.archiveUrl(url)}
          className={`${BASE_PILL} ${heightClass} cursor-pointer border-transparent bg-accent text-accent-foreground hover:opacity-90`}
        >
          <ArrowClockwise size={compact ? 14 : 16} weight="bold" aria-hidden="true" />
          <span>Retry</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void store.archiveUrl(url)}
          disabled={urlState.status === "loading"}
          aria-busy={urlState.status === "loading"}
          className={`${BASE_PILL} ${heightClass} cursor-pointer border-transparent bg-accent text-accent-foreground hover:opacity-90 disabled:cursor-wait disabled:opacity-80`}
        >
          {urlState.status === "loading" ? (
            <>
              <CircleNotch
                size={compact ? 14 : 16}
                weight="bold"
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              <span>Archiving...</span>
            </>
          ) : (
            <>
              <Archive size={compact ? 14 : 16} weight="bold" aria-hidden="true" />
              <span>{compact ? "Archive" : "Archive post"}</span>
            </>
          )}
        </button>
      )}
    </>
  );
}

export function ArchiveOverlay({ store }: { store: InstagramArchiveStore }) {
  const { currentUrl, urlState, hoverTarget, hoverUrlState, sessionExpiredNotice } =
    useSyncExternalStore(store.subscribe, store.getSnapshot);

  if (sessionExpiredNotice) {
    return (
      <div className="fixed right-[20px] bottom-[84px] z-[2147483647] flex max-w-[300px] items-start gap-[8px] rounded-xl border border-border bg-card p-[12px] text-foreground shadow-lg">
        <WarningCircle
          size={16}
          className="mt-[2px] shrink-0 text-destructive"
          aria-hidden="true"
        />
        <p role="alert" className="m-0 flex-1 text-xs leading-snug text-foreground">
          {sessionExpiredNotice}
        </p>
        <button
          type="button"
          onClick={() => store.dismissSessionExpiredNotice()}
          aria-label="Dismiss notification"
          className="inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    );
  }

  const showHover = hoverTarget !== null && hoverTarget.url !== currentUrl;

  return (
    <>
      {showHover && (
        <div
          style={{ top: hoverTarget.top, left: hoverTarget.left }}
          className="fixed z-[2147483646] flex -translate-x-full -translate-y-full flex-col items-end gap-[6px]"
        >
          <ArchivePill
            url={hoverTarget.url}
            urlState={hoverUrlState}
            store={store}
            compact
          />
        </div>
      )}

      {currentUrl && (
        <div className="fixed right-[20px] bottom-[84px] z-[2147483647] flex flex-col items-end gap-[8px]">
          <ArchivePill url={currentUrl} urlState={urlState} store={store} />
        </div>
      )}
    </>
  );
}
