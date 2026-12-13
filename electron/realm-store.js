'use strict';

const Realm = require('realm');

const COLLECTIONS = ['complaints', 'citizens', 'users', 'audit_log', 'settings', 'session'];

const AppRecordSchema = {
  name: 'AppRecord',
  primaryKey: '_id',
  properties: {
    _id: 'string',
    collection: { type: 'string', indexed: true },
    payload: 'string',
    updatedAt: 'date'
  }
};

class RealmStore {
  constructor(filePath) {
    this.realm = new Realm({
      path: filePath,
      schema: [AppRecordSchema],
      schemaVersion: 1,
      onMigration: () => {}
    });
  }

  _assertCollection(collection) {
    if (!COLLECTIONS.includes(collection)) throw new Error(`Invalid collection: ${collection}`);
  }

  get(collection) {
    this._assertCollection(collection);
    return this.realm.objects('AppRecord').filtered('collection == $0', collection)
      .map(record => JSON.parse(record.payload));
  }

  put(collection, value) {
    this._assertCollection(collection);
    if (!Array.isArray(value)) throw new Error('Collection value must be an array');
    this.realm.write(() => {
      this.realm.delete(this.realm.objects('AppRecord').filtered('collection == $0', collection));
      value.forEach((item, index) => {
        const id = String(item && (item.id || item._id || item.key) || `${collection}-${index}`);
        this.realm.create('AppRecord', {
          _id: `${collection}:${id}`,
          collection,
          payload: JSON.stringify(item),
          updatedAt: new Date()
        });
      });
    });
  }

  exportAll() {
    return Object.fromEntries(COLLECTIONS.map(collection => [`app_${collection}`, this.get(collection)]));
  }

  importAll(data) {
    if (!data || typeof data !== 'object') throw new Error('Invalid backup');
    this.realm.write(() => {
      for (const collection of COLLECTIONS) {
        const key = `app_${collection}`;
        if (Array.isArray(data[key])) {
          this.realm.delete(this.realm.objects('AppRecord').filtered('collection == $0', collection));
          data[key].forEach((item, index) => {
            const id = String(item && (item.id || item._id || item.key) || `${collection}-${index}`);
            this.realm.create('AppRecord', {
              _id: `${collection}:${id}`,
              collection,
              payload: JSON.stringify(item),
              updatedAt: new Date()
            });
          });
        }
      }
    });
  }

  close() { if (!this.realm.isClosed) this.realm.close(); }
}

module.exports = { RealmStore };
