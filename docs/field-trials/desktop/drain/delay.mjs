// Exercise delayed response delivery after publication using synthetic studio children only.
import { ServerResponse } from 'node:http';
if (process.send && process.env.LCA_STUDIO_ORIGIN) {
  const end = ServerResponse.prototype.end;
  ServerResponse.prototype.end = function (...args) {
    if (!this.req.url?.endsWith('/api/apply') || this.statusCode !== 200) {
      return end.apply(this, args);
    }
    setTimeout(() => {
      if (process.env.LCA_TEST_DISCONNECT === "1") this.destroy();
      else end.apply(this, args);
    }, 1800);
    return this;
  };
}
