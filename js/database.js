/* IndexedDB wrapper.
   Stores:
     orders      - order master (key: awb)            index: orderCode
     recordings  - one metadata row per recording     indexes: orderId, awb, status, employeeId
     chunks      - 1-second video pieces while recording (crash recovery)
     videos      - the finished video Blob (key: recording id)
     kv          - small settings (e.g. chosen save folder handle)
*/
const DB = (() => {
  const NAME = 'pokonut_vms', VERSION = 1;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const rq = indexedDB.open(NAME, VERSION);
      rq.onupgradeneeded = () => {
        const db = rq.result;
        const o = db.createObjectStore('orders', { keyPath: 'awb' });
        o.createIndex('orderCode', 'orderCode');
        const r = db.createObjectStore('recordings', { keyPath: 'id' });
        r.createIndex('orderId', 'orderId');
        r.createIndex('awb', 'awb');
        r.createIndex('status', 'storageStatus');
        r.createIndex('employeeId', 'employeeId');
        db.createObjectStore('chunks', { keyPath: ['recId', 'seq'] });
        db.createObjectStore('videos', { keyPath: 'id' });
        db.createObjectStore('kv', { keyPath: 'key' });
      };
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error);
    });
    return dbp;
  }

  // Run one request; resolves AFTER the transaction commits (so data is really stored).
  async function run(store, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      let result;
      const rq = fn(tx.objectStore(store));
      if (rq) rq.onsuccess = () => { result = rq.result; };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  }

  const put = (s, v) => run(s, 'readwrite', st => st.put(v));
  const get = (s, k) => run(s, 'readonly', st => st.get(k));
  const del = (s, k) => run(s, 'readwrite', st => st.delete(k));
  const all = s => run(s, 'readonly', st => st.getAll());
  const clear = s => run(s, 'readwrite', st => st.clear());
  const byIndex = (s, idx, val) => run(s, 'readonly', st => st.index(idx).getAll(val));

  async function bulkPut(s, items) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(s, 'readwrite');
      const st = tx.objectStore(s);
      items.forEach(i => st.put(i));
      tx.oncomplete = () => resolve(items.length);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  }

  const count = s => run(s, 'readonly', st => st.count());
  const chunkRange = id => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
  const getChunks = id => run('chunks', 'readonly', st => st.getAll(chunkRange(id)));
  const deleteChunks = id => run('chunks', 'readwrite', st => st.delete(chunkRange(id)));

  // kv helpers
  const setKV = (key, value) => put('kv', { key, value });
  const getKV = async key => { const r = await get('kv', key); return r ? r.value : undefined; };

  return { open, put, get, del, all, clear, byIndex, bulkPut, count, getChunks, deleteChunks, setKV, getKV };
})();
