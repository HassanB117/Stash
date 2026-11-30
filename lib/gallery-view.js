const { digest } = require('./cache-identity');
const { compareCaptures, normalizeZone } = require('./capture-dates');

class GalleryView {
  constructor(captureDates, captureGroups) {
    this.captureDates = captureDates;
    this.captureGroups = captureGroups;
    this.sourceRevisions = new WeakMap();
    this.views = new Map();
  }

  projectGroups(snapshot, namespace, grouping) {
    const revision = this.captureGroups.revision;
    const cached = this.groups;
    if (cached?.snapshot === snapshot && cached.namespace === namespace &&
        cached.revision === revision && cached.grouping === grouping) return cached.value;
    const value = this.captureGroups.project(snapshot, { namespace }, grouping);
    this.groups = { snapshot, namespace, revision, grouping, value };
    return value;
  }

  sourceRevision(file, namespace) {
    if (this.sourceRevisions.has(file)) return this.sourceRevisions.get(file);
    const revision = digest([namespace, file.path, file.signature]);
    this.sourceRevisions.set(file, revision);
    return revision;
  }

  read(state, cfg, gallery) {
    const { games: snapshot, namespace } = state;
    const zone = normalizeZone(cfg?.captureTimezone ?? '') || '';
    const grouping = gallery && cfg?.groupCaptures !== false;
    const pairRevision = grouping ? this.captureGroups.revision : 0;
    const key = JSON.stringify([state.revision, zone, grouping, pairRevision, this.captureDates.revision]);
    const cached = this.views.get(gallery);
    if (cached?.snapshot === snapshot && cached.key === key) return cached;
    const projected = grouping ? this.projectGroups(snapshot, namespace, true).games : snapshot;
    const games = this.captureDates.project(projected, namespace, zone);
    const raw = new Map(Object.values(snapshot).flat().map(file => [file.path, file]));
    for (const files of Object.values(games)) {
      for (const item of files) {
        item.sourceRevision = this.sourceRevision(raw.get(item.path), namespace);
        for (const variant of Object.values(item.variants || {})) {
          variant.sourceRevision = this.sourceRevision(raw.get(variant.path), namespace);
        }
      }
    }
    const items = Object.entries(games).flatMap(([game, files]) => files.map(item => ({ ...item, game }))).sort(compareCaptures);
    const revision = digest([state.revision, zone, grouping, items]);
    let physicalTotal = 0;
    let maxMtime = 0;
    for (const files of Object.values(snapshot)) {
      physicalTotal += files.length;
      if (files.length && files[0].mtime > maxMtime) maxMtime = files[0].mtime;
    }
    const view = { snapshot, key, games, items, revision, grouping, physicalTotal, maxMtime };
    this.views.set(gallery, view);
    return view;
  }
}

module.exports = { GalleryView };
