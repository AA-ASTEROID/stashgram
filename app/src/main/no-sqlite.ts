/** The Telegram library can store sessions in SQLite. We keep the session encrypted by the OS instead, so the native module is left out. */
export default class {
  constructor() {
    throw new Error('SQLite storage is not included in this app')
  }
}
