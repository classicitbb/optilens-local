"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

function ownerError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

function digest(token) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) {
    throw ownerError("Invalid Auto-drive owner token.", 400);
  }
  return createHash("sha256").update(token).digest("hex");
}

function createBeSwiftAutoDrive(ownerFile) {
  let tail = Promise.resolve();
  function serialize(work) {
    const result = tail.then(work);
    tail = result.catch(() => {});
    return result;
  }

  async function readOwner() {
    try {
      const value = JSON.parse(await fs.readFile(ownerFile, "utf8"));
      if (value !== null && !/^[a-f0-9]{64}$/.test(value?.digest || "")) {
        throw new Error("Invalid Auto-drive ownership record.");
      }
      return value;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      // Fail closed on malformed or unreadable state, not as an empty owner.
      throw ownerError("Auto-drive ownership state is unavailable.", 503);
    }
  }

  async function writeOwner(value) {
    const temporary = ownerFile + "." + randomUUID() + ".tmp";
    await fs.mkdir(path.dirname(ownerFile), { recursive: true });
    try {
      await fs.writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
      await fs.rename(temporary, ownerFile);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }

  return {
    async enable(token) {
      const hashed = digest(token);
      return serialize(async () => {
        await writeOwner({ digest: hashed });
        return { ownsAutoDrive: true };
      });
    },
    async disable(token) {
      const hashed = digest(token);
      return serialize(async () => {
        if ((await readOwner())?.digest === hashed) await writeOwner(null);
        return { ownsAutoDrive: false };
      });
    },
    async status(token) {
      const hashed = digest(token);
      return serialize(async () => ({ ownsAutoDrive: (await readOwner())?.digest === hashed }));
    },
    async claim(token, nextQueued, claim) {
      const hashed = digest(token);
      return serialize(async () => {
        if ((await readOwner())?.digest !== hashed) {
          throw ownerError("Another workstation has Auto-drive. Turn it on here to take over.", 409);
        }
        const queued = await nextQueued();
        if (!queued) return { claimed: null };
        try {
          return { claimed: await claim(queued.claimCode) };
        } catch (error) {
          // Manual claims can occur independently, but only one can win the database UPDATE.
          if (error.statusCode === 404) return { claimed: null };
          throw error;
        }
      });
    },
  };
}

module.exports = { createBeSwiftAutoDrive };
