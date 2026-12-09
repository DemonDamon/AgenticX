// electron-builder 26 accepts a single afterPack module. Run both hooks.
const verifyBundledBackend = require("./verify-bundled-backend").default;
const packNmHost = require("./pack-nm-host").default;

exports.default = async function afterPack(context) {
  await verifyBundledBackend(context);
  await packNmHost(context);
};
