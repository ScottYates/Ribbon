export class ApiError extends Error {
  constructor(code, message, data = {}) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

export class Api {
  constructor(server, token, fetcher = (...a) => fetch(...a)) {
    this.server = server;
    this.token = token;
    this.fetcher = fetcher;
  }

  async call(path, body) {
    let response, data;
    try {
      response = await this.fetcher(`${this.server}/api/v1/${path}`, {
        method: body ? "POST" : "GET",
        headers: { ...(body && { "Content-Type": "application/json" }), ...(this.token && { "X-Ribbon-Token": this.token }) },
        body: body && JSON.stringify(body),
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(90_000),
      });
    } catch {
      throw new ApiError("offline", "The server could not be reached.");
    }
    try {
      data = await response.json();
    } catch {
      throw new ApiError("offline", `The server gave an unexpected answer (${response.status}).`);
    }
    if (!response.ok) throw new ApiError(data.error || "http", data.message || "The server refused the request.", data);
    return data;
  }

  pair(code, name, browser) { return this.call("pair", { code, name, browser }); }
  unpair() { return this.call("unpair", {}); }
  state() { return this.call("state"); }
  sync(body) { return this.call("sync", body); }
  status(body) { return this.call("status", body); }
}
