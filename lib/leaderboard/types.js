export class NotImplementedAdapterError extends Error {
    constructor(id) { super(`leaderboard adapter "${id}" is an interface stub and is not implemented yet`); }
}
