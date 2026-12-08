import type { LngLat } from '../geo';
import { lang, t } from '../i18n';
import { type Place, searchPlaces, type Stop } from '../sources/entur';
import { load, save } from '../storage';

interface StopRef {
  id: string;
  name: string;
  lng: number;
  lat: number;
}

/** A stop you often go to, and the stop you go from when GPS is off. */
export interface Favorite extends StopRef {
  from: StopRef;
}

const isStopRef = (v: unknown): v is StopRef => {
  const s = v as StopRef;
  return typeof v === 'object' && v !== null && typeof s.id === 'string' && typeof s.name === 'string'
    && Number.isFinite(s.lng) && Number.isFinite(s.lat);
};
const isFavorites = (v: unknown): v is Favorite[] => Array.isArray(v) && v.every((f) => isStopRef(f) && isStopRef((f as Favorite).from));

export const loadFavorites = () => load('busFavorites', isFavorites) ?? [];
export const saveFavorites = (favorites: Favorite[]) => save('busFavorites', favorites);

/** "Sørlandssenteret vest, Kristiansand" → "Sørlandssenteret vest". */
const shortName = (label: string) => label.split(',')[0].trim();

export interface FavoriteFormElements {
  root: HTMLElement;
  input: HTMLInputElement;
  results: HTMLUListElement;
  note: HTMLElement;
  cancel: HTMLButtonElement;
}

/** "Where to?": search for a stop and save it, starting from the stop you have now. */
export class FavoriteForm {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private request: AbortController | null = null;
  private places: Place[] = [];

  constructor(
    private readonly el: FavoriteFormElements,
    private readonly from: () => Stop | null,
    private readonly near: () => LngLat | null,
    private readonly onSave: (f: Favorite) => void,
    private readonly onClose: () => void,
  ) {
    el.input.placeholder = t.favSearch;
    el.input.setAttribute('aria-label', t.favSearch);
    el.cancel.textContent = t.cancel;
    el.cancel.addEventListener('click', () => this.close());
    el.input.addEventListener('input', () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.search(), 250);
    });
    el.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && this.places[0]) this.choose(this.places[0]);
      if (e.key === 'Escape') this.close();
    });
  }

  get isOpen() {
    return !this.el.root.hidden;
  }

  open() {
    this.el.root.hidden = false;
    this.renderNote();
    if (matchMedia('(pointer: fine)').matches) this.el.input.focus();
  }

  close() {
    if (!this.isOpen) return;
    this.el.root.hidden = true;
    this.el.input.value = '';
    this.render([]);
    clearTimeout(this.timer);
    this.request?.abort();
    this.onClose();
  }

  /** The from-stop changed while the form is open. */
  renderNote() {
    const stop = this.from();
    this.el.note.textContent = stop ? t.favFromNote(stop.name) : t.favNeedStop;
    this.el.note.classList.toggle('problem', !stop);
  }

  private choose(p: Place) {
    const from = this.from();
    if (!from || !p.id) return this.renderNote();
    this.onSave({ id: p.id, name: shortName(p.label), lng: p.lng, lat: p.lat, from: { id: from.id, name: from.name, lng: from.lng, lat: from.lat } });
    this.close();
  }

  private async search() {
    this.request?.abort();
    const text = this.el.input.value.trim();
    if (text.length < 2) return this.render([]);
    const request = (this.request = new AbortController());
    try {
      this.render(await searchPlaces(text, this.near(), lang === 'nb' ? 'no' : 'en', request.signal, true), t.noMatches);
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
      button.className = 'place kind-stop';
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
