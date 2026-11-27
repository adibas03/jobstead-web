import { For, Match, Switch, createResource } from 'solid-js';
import { fetchCounters } from '../lib/api';

/**
 * V1 headline totals (brief §6.5). Numbers come pre-derived from the
 * Counters-read Worker via the shared helper. Built as a row of stat tiles so
 * the V1.1 dashboard can extend the same strip rather than replace it.
 * Loading: one row. Failure: the strip hides.
 */
const TILES = [
  ['reviewed', 'jobs reviewed'],
  ['skip_recommended', 'told to skip'],
  ['resume_generated', 'resumes generated'],
  ['cover_letter_generated', 'cover letters generated'],
] as const;

const fmt = new Intl.NumberFormat('en-US');

export default function Totals() {
  const [data] = createResource(fetchCounters);
  return (
    <Switch>
      <Match when={data.loading}>
        <div class="totals-loading" role="status">
          Loading totals…
        </div>
      </Match>
      <Match when={data()}>
        {(d) => (
          <ul class="totals" aria-label="Jobstead totals so far">
            <For each={TILES}>
              {([k, label]) => (
                <li>
                  <span class="num">{fmt.format(d().totals[k] ?? 0)}</span>
                  <span class="lbl">{label}</span>
                </li>
              )}
            </For>
          </ul>
        )}
      </Match>
    </Switch>
  );
}
