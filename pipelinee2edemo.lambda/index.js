"use strict";

exports.handler = async () => ({
  body: JSON.stringify({ release: 6, status: "ok" }),
  statusCode: 200,
});
