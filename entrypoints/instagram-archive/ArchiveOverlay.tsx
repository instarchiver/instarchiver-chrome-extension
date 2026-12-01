import { useSyncExternalStore } from "react";
import {
  Archive,
  ArrowClockwise,
  ArrowSquareOut,
  CheckCircle,
  CircleNotch,
  Stop,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import type { InstagramArchiveStore, ProfileArchiveState, UrlV2State } from "./store";

const BASE_PILL =
  "inline-flex items-center rounded-full border font-medium shadow-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function ErrorAlertCard({
  error,
  onDismiss,
  dismissLabel,
}: {
  error: string;
  onDismiss: () => void;
  dismissLabel: string;
}) {
  return (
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
        <p className="m-0 flex-1 text-xs leading-snug text-destructive">{error}</p>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={dismissLabel}
          className="inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function ArchivePill({
  url,
  state,
  store,
  compact = false,
}: {
  url: string;
  state: UrlV2State;
  store: InstagramArchiveStore;
  compact?: boolean;
}) {
  const heightClass = compact
    ? "h-[34px] gap-[6px] px-[12px] text-[12px]"
    : "h-[40px] gap-[8px] px-[14px] text-[13px]";
  const iconSize = compact ? 14 : 16;
  const archive = () => void store.inspectUrlV2(url);

  return (
    <>
      {state.status === "error" && (
        <ErrorAlertCard
          error={state.error}
          onDismiss={() => store.clearV2Error(url)}
          dismissLabel="Dismiss archive error"
        />
      )}

      {state.status === "success" && state.post ? (
        <div className={`${BASE_PILL} ${heightClass} border-border bg-card text-foreground`}>
          <CheckCircle
            size={iconSize}
            weight="fill"
            className="shrink-0 text-success"
            aria-hidden="true"
          />
          <span>{state.created ? "Archived" : "Already archived"}</span>
          <a
            href={state.post.postUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-[4px] rounded-md px-[6px] py-[2px] text-xs font-semibold text-accent hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span>View</span>
            <ArrowSquareOut size={13} aria-hidden="true" />
          </a>
        </div>
      ) : (
        <button
          type="button"
          onClick={archive}
          disabled={state.status === "loading"}
          aria-busy={state.status === "loading"}
          className={`${BASE_PILL} ${heightClass} cursor-pointer border-transparent bg-accent text-accent-foreground hover:opacity-90 disabled:cursor-wait disabled:opacity-80`}
        >
          {state.status === "loading" ? (
            <>
              <CircleNotch
                size={iconSize}
                weight="bold"
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              <span>Archiving...</span>
            </>
          ) : state.status === "error" ? (
            <>
              <ArrowClockwise size={iconSize} weight="bold" aria-hidden="true" />
              <span>Retry</span>
            </>
          ) : (
            <>
              <Archive size={iconSize} weight="bold" aria-hidden="true" />
              <span>{compact ? "Archive" : "Archive post"}</span>
            </>
          )}
        </button>
      )}
    </>
  );
}

function ProfileArchivePanel({
  state,
  store,
}: {
  state: ProfileArchiveState;
  store: InstagramArchiveStore;
}) {
  const pillClass = `${BASE_PILL} h-[40px] gap-[8px] px-[14px] text-[13px]`;

  if (state.status === "running") {
    const { processed, total } = state.counts;
    return (
      <div role="status" className={`${pillClass} border-border bg-card text-foreground`}>
        <CircleNotch
          size={16}
          weight="bold"
          className="shrink-0 animate-spin text-accent motion-reduce:animate-none"
          aria-hidden="true"
        />
        <span>
          Archiving {processed}
          {total !== null ? ` / ${total}` : ""}
        </span>
        <button
          type="button"
          onClick={() => store.stopProfileArchive()}
          className="inline-flex cursor-pointer items-center gap-[4px] rounded-md px-[6px] py-[2px] text-xs font-semibold text-destructive hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
        >
          <Stop size={13} weight="fill" aria-hidden="true" />
          <span>Stop</span>
        </button>
      </div>
    );
  }

  if (state.status === "finished") {
    const { result } = state;
    const { created, existing, failed } = result.counts;
    return (
      <>
        {result.error && (
          <ErrorAlertCard
            error={result.error}
            onDismiss={() => store.dismissProfileResult()}
            dismissLabel="Dismiss profile archive error"
          />
        )}
        <div className={`${pillClass} border-border bg-card text-foreground`}>
          <CheckCircle
            size={16}
            weight="fill"
            className="shrink-0 text-success"
            aria-hidden="true"
          />
          <span>
            {result.status === "stopped" ? "Stopped: " : ""}
            {created} new · {existing} already · {failed} failed
          </span>
          <button
            type="button"
            onClick={() => store.dismissProfileResult()}
            aria-label="Dismiss profile archive summary"
            className="inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </>
    );
  }

  return (
    <button
      type="button"
      onClick={() => void store.startProfileArchive()}
      className={`${pillClass} cursor-pointer border-transparent bg-accent text-accent-foreground hover:opacity-90`}
    >
      <Archive size={16} weight="bold" aria-hidden="true" />
      <span>Archive all posts</span>
    </button>
  );
}

export function ArchiveOverlay({ store }: { store: InstagramArchiveStore }) {
  const {
    currentUrl,
    v2State,
    hoverTarget,
    hoverV2State,
    sessionExpiredNotice,
    profileUsername,
    profileState,
  } = useSyncExternalStore(store.subscribe, store.getSnapshot);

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
            state={hoverV2State}
            store={store}
            compact
          />
        </div>
      )}

      {currentUrl && (
        <div className="fixed right-[20px] bottom-[84px] z-[2147483647] flex flex-col items-end gap-[8px]">
          <ArchivePill
            url={currentUrl}
            state={v2State}
            store={store}
          />
        </div>
      )}

      {!currentUrl && profileUsername && (
        <div className="fixed right-[20px] bottom-[84px] z-[2147483647] flex flex-col items-end gap-[8px]">
          <ProfileArchivePanel state={profileState} store={store} />
        </div>
      )}
    </>
  );
}
