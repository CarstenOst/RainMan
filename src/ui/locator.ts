import type { LngLat } from '../geo';
import { lang, t } from '../i18n';
import { type Place, searchPlaces } from '../sources/entur';

export interface LocatorElements {
  panel: HTMLElement;
  toggle: HTMLElement;
  input: HTMLInputElement;
  results: HTMLUListElement;
  message: HTMLElement;
  gps: HTMLButtonElement;
  pick: HTMLButtonElement;
}

export interface LocatorActions {
  near: () => LngLat | null;
  place: (p: LngLat) => void;
  gps: () => void;
  pickOnMap: () => void;
}

const finePointer = matchMedia('(pointer: fine)');

/** Where you are: search for an address or stop, use GPS, or pick a spot on the map. */
export class Locator {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private request: AbortController | null = null;
  private places: Place[] = [];

  constructor(
    private readonly el: LocatorElements,
    private readonly actions: LocatorActions,
  ) {
    el.input.placeholder = t.searchPlace;
    el.input.setAttribute('aria-label', t.searchPlace);
    el.gps.querySelector('span')!.textContent = t.useGps;
    el.pick.querySelector('span')!.textContent = t.pickOnMap;
    el.input.addEventListener('input', () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.search(), 250);
    });
    el.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && this.places[0]) this.choose(this.places[0]);
    });
    el.gps.addEventListener('click', () => {
      this.close();
      actions.gps();
    });
    el.pick.addEventListener('click', () => {
      this.close();
      actions.pickOnMap();
    });
    el.toggle.addEventListener('click', () => (this.isOpen ? this.close() : this.open()));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) {
        this.close();
        el.toggle.focus();
      }
    });
    // a click anywhere else closes it, the map included
    document.addEventListener('pointerdown', (e) => {
      const target = e.target as Node;
      if (this.isOpen && !el.panel.contains(target) && !el.toggle.contains(target)) this.close();
    });
  }

  get isOpen() {
    return !this.el.panel.hidden;
  }

  /** Open it; `problem` says why, e.g. that GPS failed. */
  open(problem?: string) {
    this.el.panel.hidden = false;
    this.el.toggle.setAttribute('aria-expanded', 'true');
    this.el.message.textContent = problem ?? (finePointer.matches ? t.rightClickTip : '');
    this.el.message.classList.toggle('problem', !!problem);
    // on a phone the keyboard would cover the map before you chose GPS
    if (finePointer.matches) this.el.input.focus();
  }

  close() {
    this.el.panel.hidden = true;
    this.el.toggle.setAttribute('aria-expanded', 'false');
    clearTimeout(this.timer);
    this.request?.abort();
  }

  private choose(p: Place) {
    this.close();
    this.el.input.value = '';
    this.render([]);
    this.actions.place({ lng: p.lng, lat: p.lat });
  }

  private async search() {
    this.request?.abort();
    const text = this.el.input.value.trim();
    if (text.length < 2) return this.render([]);
    const request = (this.request = new AbortController());
    try {
      this.render(await searchPlaces(text, this.actions.near(), lang === 'nb' ? 'no' : 'en', request.signal), t.noMatches);
    } catch (err) {
      if (request.signal.aborted) return;
      console.warn(err);
      this.render([], t.searchError);
    }
  }

  private render(places: Place[], empty = '') {
    this.places = places;
    const items = places.map((p) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `place kind-${p.kind}`;
      button.textContent = p.label;
      button.addEventListener('click', () => this.choose(p));
      const li = document.createElement('li');
      li.append(button);
      return li;
    });
    if (!places.length && empty) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = empty;
      items.push(li);
    }
    this.el.results.replaceChildren(...items);
  }
}
