// A fingerprint of the viewer's files. The viewer reports it at /ping; the MCP server compares it with the files on
// disk, so after an update the old viewer is replaced by itself, with no restart by hand.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
export function viewerBuild(dir) {
    const h = crypto.createHash('sha1');
    for (const f of ['server.js', 'app.js', 'index.html']) {
        try {
            h.update(fs.readFileSync(path.join(dir, f)));
        }
        catch {
            h.update('missing:' + f);
        }
    }
    return h.digest('hex').slice(0, 12);
}
