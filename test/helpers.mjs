import * as model from '../public/lib/model.js';

export const DAY = '2026-01-02';
let clock = 0;
export const tick = () => ++clock;
export const stateWith = (...listings) => {
  const state = model.emptyState();
  for (const l of listings) model.addListing(state, l, DAY);
  return state;
};
export const only = (state) => { const [p, ...more] = model.views(state); if (more.length) throw new Error('more than one product'); return p; };
export const reload = (state) => model.cleanState(JSON.parse(JSON.stringify(state)));
