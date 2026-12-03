import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { prependFeed, removeFeed, resetFeed } from "../../utils/FeedSlice";
import {
  FEED_PAGE_SIZE,
  PREFETCH_THRESHOLD,
  loadFeedIntoStore,
  prefetchUserPhotos,
} from "../../utils/feedLoader";
import SwipeDeck, { SwipeActions } from "./SwipeDeck";
import FeedFilters from "./FeedFilters";
import ProfileDetailModal from "./ProfileDetailModal";
import MatchModal from "./MatchModal";
import Alert from "./ui/Alert";
import Button from "./ui/Button";
import Card from "./ui/Card";
import Skeleton from "./ui/Skeleton";
import { useToast } from "../context/useAppContexts";
import api from "../lib/api";

const EMPTY_FILTERS = { city: "", gender: "", skills: [] };

const Feed = () => {
  const feed = useSelector((store) => store.feed);
  const remainingUsers = useMemo(() => (Array.isArray(feed) ? feed : []), [feed]);
  const dispatch = useDispatch();
  const { toast } = useToast();
  const [errorMessage, setErrorMessage] = useState("");
  const [isLoading, setIsLoading] = useState(() => !Array.isArray(feed));
  const [isSending, setIsSending] = useState(false);
  const [page, setPage] = useState(() => (Array.isArray(feed) && feed.length >= FEED_PAGE_SIZE ? 2 : 1));
  const [hasMore, setHasMore] = useState(true);
  const [total, setTotal] = useState(0);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [activeFilters, setActiveFilters] = useState(EMPTY_FILTERS);
  const [detailUser, setDetailUser] = useState(null);
  const [matchUser, setMatchUser] = useState(null);
  const [lastSwipe, setLastSwipe] = useState(null);
  const [undoAvailable, setUndoAvailable] = useState(false);
  const [deckBusy, setDeckBusy] = useState(false);
  const deckRef = useRef(null);
  const prefetchingRef = useRef(false);
  const filtersRef = useRef(activeFilters);
  const hasMoreRef = useRef(hasMore);
  const pageRef = useRef(page);

  useEffect(() => {
    filtersRef.current = activeFilters;
  }, [activeFilters]);

  useEffect(() => {
    hasMoreRef.current = hasMore;
  }, [hasMore]);

  useEffect(() => {
    pageRef.current = page;
  }, [page]);

  useEffect(() => {
    if (remainingUsers.length > 0) {
      prefetchUserPhotos(remainingUsers.slice(0, 5));
    }
  }, [remainingUsers]);

  const prefetchNextPage = useCallback(async (currentPage, filterSet = filtersRef.current) => {
    if (prefetchingRef.current || !hasMoreRef.current) return;
    prefetchingRef.current = true;
    const nextPage = currentPage + 1;
    try {
      const result = await loadFeedIntoStore(dispatch, {
        page: nextPage,
        append: true,
        filters: filterSet,
      });
      pageRef.current = nextPage;
      hasMoreRef.current = result.hasMore;
      setPage(nextPage);
      setHasMore(result.hasMore);
      setTotal(result.total);
    } catch {
      /* silent — user can still swipe current buffer */
    } finally {
      prefetchingRef.current = false;
    }
  }, [dispatch]);

  const ensureBuffer = useCallback((remainingCount, currentPage) => {
    if (remainingCount <= PREFETCH_THRESHOLD && hasMoreRef.current) {
      prefetchNextPage(currentPage);
    }
  }, [prefetchNextPage]);

  const loadFeed = useCallback(async (pageNum = 1, append = false, filterSet = filtersRef.current) => {
    try {
      setIsLoading(!append);
      setErrorMessage("");
      const result = await loadFeedIntoStore(dispatch, {
        page: pageNum,
        append,
        filters: filterSet,
      });
      setTotal(result.total);
      hasMoreRef.current = result.hasMore;
      pageRef.current = pageNum;
      setHasMore(result.hasMore);
      setPage(pageNum);

      if (!append && result.hasMore && result.users.length > 0) {
        prefetchNextPage(pageNum, filterSet);
      }
    } catch (error) {
      setErrorMessage(error.message || "Failed to load feed");
    } finally {
      setIsLoading(false);
    }
  }, [dispatch, prefetchNextPage]);

  useEffect(() => {
    if (Array.isArray(feed)) {
      if (feed.length > 0) {
        ensureBuffer(feed.length, pageRef.current);
      }
      return undefined;
    }

    let cancelled = false;
    (async () => {
      try {
        const result = await loadFeedIntoStore(dispatch, {
          page: 1,
          append: false,
          filters: EMPTY_FILTERS,
        });
        if (cancelled) return;
        setTotal(result.total);
        hasMoreRef.current = result.hasMore;
        pageRef.current = 1;
        setHasMore(result.hasMore);
        setPage(1);
        if (result.hasMore && result.users.length > 0) {
          prefetchNextPage(1, EMPTY_FILTERS);
        }
      } catch (error) {
        if (!cancelled) setErrorMessage(error.message || "Failed to load feed");
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // Run initial feed hydration on mount only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyFilters = () => {
    filtersRef.current = filters;
    hasMoreRef.current = true;
    pageRef.current = 1;
    setActiveFilters(filters);
    setPage(1);
    setHasMore(true);
    setLastSwipe(null);
    setUndoAvailable(false);
    dispatch(resetFeed());
    loadFeed(1, false, filters);
  };

  const resetFilters = () => {
    filtersRef.current = EMPTY_FILTERS;
    hasMoreRef.current = true;
    pageRef.current = 1;
    setFilters(EMPTY_FILTERS);
    setActiveFilters(EMPTY_FILTERS);
    setPage(1);
    setHasMore(true);
    setLastSwipe(null);
    setUndoAvailable(false);
    dispatch(resetFeed());
    loadFeed(1, false, EMPTY_FILTERS);
  };

  const deckLocked = isSending || deckBusy;

  const afterSwipe = (user, status, res, { isSuper = false } = {}) => {
    const matched = Boolean(res?.data?.matched);
    setLastSwipe({ user, status, matched });
    setUndoAvailable(!matched);
    dispatch(removeFeed(user._id));
    ensureBuffer(Math.max(0, remainingUsers.length - 1), pageRef.current);

    if (status === "interested") {
      if (matched) {
        setMatchUser(user);
        toast(isSuper ? "Super match! ⭐" : "It's a match! 🎉", "success");
      } else {
        toast(isSuper ? "Super Connect sent! ⭐" : "Connection request sent!", "success");
        toast("Changed your mind? You can undo once.", "info");
      }
    } else {
      toast("Passed — undo once if you want them back.", "info");
    }
  };

  const sendRequest = async (status, user) => {
    try {
      setIsSending(true);
      setErrorMessage("");
      const res = await api.post(`request/send/${status}/${user._id}`);
      afterSwipe(user, status, res);
      return true;
    } catch (error) {
      setErrorMessage(error.message || "Failed to send request");
      return false;
    } finally {
      setIsSending(false);
    }
  };

  const superConnect = async (user) => {
    try {
      setIsSending(true);
      setErrorMessage("");
      const res = await api.post(`request/super/${user._id}`);
      afterSwipe(user, "interested", res, { isSuper: true });
      return true;
    } catch (error) {
      setErrorMessage(error.message || "Super Connect failed");
      return false;
    } finally {
      setIsSending(false);
    }
  };

  const undoSwipe = async () => {
    if (!lastSwipe || !undoAvailable) return;
    try {
      await api.delete(`request/undo/${lastSwipe.user._id}`);
      dispatch(prependFeed(lastSwipe.user));
      setLastSwipe(null);
      setUndoAvailable(false);
      toast("Swipe undone — profile is back", "success");
    } catch {
      toast("Could not undo this swipe", "error");
    }
  };

  const blockUser = async (user) => {
    try {
      await api.post(`user/block/${user._id}`);
      dispatch(removeFeed(user._id));
      toast("User blocked", "success");
    } catch (err) {
      toast(err.message || "Failed to block user", "error");
    }
  };

  const reportUser = async (user) => {
    const reason = window.prompt("Reason for report?");
    if (!reason || !reason.trim()) return;
    try {
      await api.post("user/report", { userId: user._id, reason: reason.trim() });
      toast("Report submitted", "success");
    } catch (err) {
      toast(err.message || "Failed to submit report", "error");
    }
  };

  if (isLoading && !remainingUsers.length) {
    return (
      <div className="container-narrow px-4 py-8 flex flex-col items-center gap-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="w-full max-w-sm h-[540px] rounded-3xl" />
        <Skeleton className="h-10 w-64" />
      </div>
    );
  }

  const current = remainingUsers[0];
  const upNext = remainingUsers.slice(1, 4);

  return (
    <div className="container-narrow px-5 sm:px-8 py-10 lg:py-12">
      <div className="text-center mb-8">
        <p className="label-caps mb-3">Discover</p>
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Find your next collaborator</h1>
        <p className="text-[15px] text-text-secondary mt-2">
          {total > 0 ? `${total} developers · ` : ""}
          {remainingUsers.length} ready to swipe
        </p>
      </div>

      <FeedFilters filters={filters} onChange={setFilters} onApply={applyFilters} onReset={resetFilters} loading={isLoading} />

      {errorMessage && <Alert variant="error" className="mb-6 max-w-sm mx-auto" onDismiss={() => setErrorMessage("")}>{errorMessage}</Alert>}

      {remainingUsers.length > 0 ? (
        <>
          <SwipeDeck
            ref={deckRef}
            user={current}
            upNext={upNext}
            onSwipeLeft={(u) => sendRequest("ignore", u)}
            onSwipeRight={(u) => sendRequest("interested", u)}
            onSuper={superConnect}
            onViewDetails={setDetailUser}
            disabled={deckLocked}
            onBusyChange={setDeckBusy}
          />
          <SwipeActions
            onPass={() => current && deckRef.current?.swipeLeft()}
            onConnect={() => current && deckRef.current?.swipeRight()}
            onSuper={() => current && deckRef.current?.swipeSuper()}
            onUndo={undoSwipe}
            canUndo={undoAvailable && !!lastSwipe}
            disabled={deckLocked}
            loading={isSending}
          />
          <p className="text-center text-xs text-text-muted mt-4">
            {remainingUsers.length} in deck · tap card for details · ⌘K search
          </p>
        </>
      ) : (
        <Card className="text-center py-20 max-w-sm mx-auto !p-10">
          <div className="size-16 rounded-2xl bg-surface-subtle flex items-center justify-center text-3xl mx-auto mb-5">🔍</div>
          <h2 className="text-xl font-bold tracking-tight">No profiles found</h2>
          <p className="text-[14px] text-text-secondary mt-2">Try adjusting filters or run npm run seed</p>
          <Button className="mt-4" variant="secondary" onClick={resetFilters}>Reset filters</Button>
        </Card>
      )}

      <ProfileDetailModal
        user={detailUser}
        open={!!detailUser}
        onClose={() => setDetailUser(null)}
        compatibility={detailUser?.compatibility}
        onConnect={() => {
          setDetailUser(null);
          deckRef.current?.swipeRight();
        }}
        onPass={() => {
          setDetailUser(null);
          deckRef.current?.swipeLeft();
        }}
        onSuper={() => {
          setDetailUser(null);
          deckRef.current?.swipeSuper();
        }}
        onBlock={blockUser}
        onReport={reportUser}
      />
      <MatchModal isOpen={!!matchUser} matchUser={matchUser} onClose={() => setMatchUser(null)} />
    </div>
  );
};

export default Feed;
