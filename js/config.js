/* POKONUT VMS - central configuration.
   Change values here; nothing else needs editing for a normal rollout. */
const VMS_CONFIG = {
  brand: 'POKONUT',
  warehouses: ['BANGALORE', 'PINJORE'],       // Pinjore ready for later
  defaultWarehouse: 'BANGALORE',
  stations: ['PS-01', 'PS-02', 'PS-03', 'PS-04', 'PS-05', 'PS-06'],

  // Invoice number "HCCPL/<code>/26-27/..." tells which warehouse ships the order.
  // A packer can only record orders of the warehouse they logged in to.
  invoiceWarehouse: { BLR: 'BANGALORE', PNJ: 'PINJORE' },

  // Barcode the packer scans to finish an order. Print it from barcodes.html
  completeBarcode: 'POKONUT-PACK-COMPLETE',
  // Other texts (spaces/dashes ignored) that also stop the recording
  completeAliases: ['PACKINGCOMPLETE', 'PICKUPCOMPLETE', 'PACKCOMPLETE'],

  // Admin dashboard PIN. NOTE: client-side only, a convenience lock, not real security.
  adminPin: '1234',

  // Video quality. 700 kbps at 480p is roughly 5 MB per minute (about half of the old 720p setting), so it saves
  // and uploads about twice as fast. For sharper video use { width: 1280, height: 720, frameRate: 24, bitsPerSecond: 1500000 }.
  video: { width: 854, height: 480, frameRate: 15, bitsPerSecond: 700000 },
  chunkMs: 1000,                               // recording is flushed to IndexedDB every second
  minFreeBytes: 300 * 1024 * 1024,             // refuse to start below 300 MB free

  // Backend API. Leave baseUrl empty when the API serves this site (same origin).
  // For Netlify + Render set e.g. 'https://pokonut-vms-api.onrender.com'.
  api: { baseUrl: '' },
  maxRecordingMin: 20,                         // auto-finish a recording left running
  minToggleSec: 5,
  keepLocalDays: 2,                            // after the server confirms an upload, free the phone copy after this many days                             // ignore a re-scan of the same code in the first 5 s

  folderName: 'POKONUT_VMS',                   // used where the browser allows folder access

  // Future OMS / Unicommerce integration. Set enabled:true and fill baseUrl.
  // Expected response: { orderId, awb, lines:[{sku,name,qty}], ... }
  oms: { enabled: false, baseUrl: '', token: '', path: '/orders/{code}' }
};
