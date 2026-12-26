import { reactive } from 'vue';
import type { ToDooReminderCard, ToDooReminderFeed } from '../../shared/to-doo-reminders';
import type { ToDooReminderSource } from '../../shared/to-doo-contracts';
import type { ToDooRequest, ToDooSelection } from './to-doo-workbench';

const validId = (id: unknown): id is string =>
  typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
const deliveryKey = (card: ToDooReminderCard) =>
  card.event.id + ':' + card.event.deliveryGeneration;

export function toDooReminderSelection(
  source: Omit<ToDooReminderSource, 'sourceType'>,
): ToDooSelection {
  return {
    task: source.taskId,
    occurrence: source.occurrenceId,
    date: source.date,
    ...(source.section === 'habits' ? { habit: source.sourceId, appPage: 'today' } : {}),
    ...(source.section === 'anniversaries' ? { anniversary: source.sourceId, appPage: 'all' } : {}),
  };
}

export function reminderIdFromUrl(href: string, origin: string): string | null {
  try {
    const url = new URL(href, origin);
    const id = url.searchParams.get('reminder');
    return url.origin === origin &&
      url.pathname === '/' &&
      url.searchParams.get('view') === 'apps' &&
      url.searchParams.get('app') === 'to-doo' &&
      validId(id)
      ? id
      : null;
  } catch {
    return null;
  }
}

export function toDooReminderMessage(
  data: unknown,
): { kind: 'open'; id: string | null } | { kind: 'update' } | null {
  if (!data || typeof data !== 'object') return null;
  const message = data as Record<string, unknown>;
  if (message.type === 'dooknow-to-doo-reminder-update') return { kind: 'update' };
  if (message.type === 'dooknow-to-doo-open-reminder')
    return { kind: 'open', id: validId(message.eventId) ? message.eventId : null };
  return null;
}

export function createToDooReminderController(
  request: ToDooRequest,
  options: { now?: () => Date; changed?: () => void; history?: boolean } = {},
) {
  const state = reactive({
    cards: [] as ToDooReminderCard[],
    missedCount: 0,
    timeZone: 'UTC',
    busy: '',
    error: '',
    loadError: '',
  });
  // ack/snooze consumes this delivery and every older copy of the same event.
  // A later snooze delivery has a higher generation and remains eligible.
  const suppressed = new Map<string, { generation: number; read: boolean }>();
  function unavailable(card: ToDooReminderCard, explicit = false) {
    const { id, deliveryGeneration, userState } = card.event;
    if (['acknowledged', 'dismissed'].includes(userState)) return true;
    const last = suppressed.get(id);
    if (!last || last.generation < deliveryGeneration) return false;
    // A system notification can reopen a read card after a fresh server read.
    // Polls, superseded deliveries and completed/snoozed actions stay suppressed.
    return !(
      explicit &&
      last.read &&
      last.generation === deliveryGeneration &&
      userState === 'read'
    );
  }
  function suppress(card: ToDooReminderCard, read: boolean) {
    const { id, deliveryGeneration } = card.event;
    const previous = suppressed.get(id);
    if (
      !previous ||
      previous.generation < deliveryGeneration ||
      (previous.generation === deliveryGeneration && !read)
    )
      suppressed.set(id, { generation: deliveryGeneration, read });
    if (suppressed.size > 512) suppressed.delete(suppressed.keys().next().value!);
  }
  const retries = new Map<string, Record<string, unknown>>();
  let disposed = false,
    generation = 0,
    activation = 0;
  let forced: ToDooReminderCard | null = null;
  async function refresh() {
    if (disposed || state.busy) return;
    const ticket = ++generation;
    try {
      const feed = (await request('/api/to-doo/reminders/pending')) as ToDooReminderFeed;
      if (disposed || ticket !== generation) return;
      let selected = forced;
      let readInAnotherTab = false;
      const pendingSelection = selected;
      if (selected) {
        try {
          const updated = (await request(
            '/api/to-doo/reminders/' + encodeURIComponent(selected.event.id),
          )) as ToDooReminderCard;
          readInAnotherTab =
            updated.event.userState === 'read' && updated.event.revision !== selected.event.revision;
          selected = readInAnotherTab ? null : updated;
        } catch (cause) {
          if (
            (cause as { status?: number })?.status === 410 ||
            (cause as { status?: number })?.status === 404
          )
            selected = null;
          else throw cause;
        }
      }
      if (disposed || ticket !== generation) return;
      // The explicit-card check follows the feed read. If the newer result
      // cleared the card, ignore older copies still present in that feed.
      if (pendingSelection && !selected) suppress(pendingSelection, readInAnotherTab);
      const latest = new Map<string, ToDooReminderCard>();
      for (const card of feed.reminders) {
        if (unavailable(card) || card.event.userState === 'read') continue;
        const existing = latest.get(card.event.id);
        if (!existing || existing.event.deliveryGeneration < card.event.deliveryGeneration)
          latest.set(card.event.id, card);
      }
      if (selected) {
        const newer = latest.get(selected.event.id);
        if (newer && newer.event.deliveryGeneration > selected.event.deliveryGeneration)
          selected = newer;
        else if (unavailable(selected, true)) selected = null;
      }
      forced = selected;
      const cards = [...latest.values()];
      if (selected) {
        state.cards = [selected, ...cards.filter((card) => card.event.id !== selected!.event.id)];
      } else state.cards = cards;
      state.missedCount = feed.missedCount;
      state.timeZone = feed.timeZone;
      state.loadError = '';
    } catch (cause) {
      if (!disposed && ticket === generation)
        state.loadError = cause instanceof Error ? cause.message : String(cause);
    }
  }
  async function open(id: string) {
    if (disposed || state.busy || !validId(id)) return false;
    const ticket = ++activation;
    ++generation;
    state.error = '';
    try {
      const card = (await request(
        '/api/to-doo/reminders/' + encodeURIComponent(id),
      )) as ToDooReminderCard;
      if (
        disposed ||
        ticket !== activation ||
        unavailable(card, true) ||
        state.cards.some(
          (c) =>
            c.event.id === card.event.id &&
            c.event.deliveryGeneration > card.event.deliveryGeneration,
        )
      )
        return false;
      forced = card;
      state.cards = [card, ...state.cards.filter((other) => other.event.id !== card.event.id)];
      return true;
    } catch (cause) {
      if (!disposed && ticket === activation)
        state.error = cause instanceof Error ? cause.message : String(cause);
      return false;
    }
  }
  async function act(
    card: ToDooReminderCard,
    action: 'read' | 'unread' | 'acknowledge' | 'dismiss' | 'snooze' | 'complete',
    value: { minutes?: number; amount?: number } = {},
  ) {
    // Delivery suppression belongs to transient cards. Notification history
    // intentionally supports restoring or snoozing an already handled event.
    // Both surfaces still submit its exact revision for the server to verify.
    const explicit =
      forced?.event.id === card.event.id &&
      forced.event.revision === card.event.revision &&
      forced.event.deliveryGeneration === card.event.deliveryGeneration;
    if (disposed || state.busy || (!options.history && unavailable(card, explicit))) return false;
    const key = [deliveryKey(card), card.event.revision, action, value.minutes, value.amount].join(
      ':',
    );
    let body = retries.get(key);
    if (!body) {
      body = {
        requestId: crypto.randomUUID(),
        expectedRevision: card.event.revision,
        ...(action === 'complete' ? {} : { action }),
        ...(action === 'snooze'
          ? {
              until: new Date(
                (options.now?.() ?? new Date()).getTime() + (value.minutes ?? 15) * 60000,
              ).toISOString(),
            }
          : {}),
        ...(action === 'complete' && value.amount !== undefined ? { amount: value.amount } : {}),
      };
      retries.set(key, body);
      if (retries.size > 512) retries.delete(retries.keys().next().value!);
    }
    ++generation;
    ++activation;
    state.busy = card.event.id;
    state.error = '';
    try {
      await request(
        '/api/to-doo/reminders/' +
          encodeURIComponent(card.event.id) +
          (action === 'complete' ? '/complete' : '/action'),
        'POST',
        body,
      );
      if (disposed) return false;
      suppress(card, action === 'read');
      if (forced?.event.id === card.event.id) forced = null;
      state.cards = state.cards.filter((other) => !unavailable(other));
      retries.delete(key);
      options.changed?.();
      return true;
    } catch (cause) {
      if (!disposed) state.error = cause instanceof Error ? cause.message : String(cause);
      return false;
    } finally {
      if (!disposed) state.busy = '';
    }
  }
  function dispose() {
    disposed = true;
    ++generation;
    ++activation;
    state.cards = [];
    retries.clear();
    suppressed.clear();
    forced = null;
  }
  return { state, refresh, open, act, dispose };
}
