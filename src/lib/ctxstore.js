/** who is running the current command? (lets shared helpers like embeds apply that person's preferences) */
const { AsyncLocalStorage } = require('async_hooks');
const als = new AsyncLocalStorage();
exports.run = (userId, fn) => als.run({ userId }, fn);
exports.userId = () => als.getStore()?.userId ?? null;
