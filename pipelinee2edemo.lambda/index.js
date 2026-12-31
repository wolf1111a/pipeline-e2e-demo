"use strict";

exports.handler = async () => ({
  body: JSON.stringify({ release: 1, status: "ok" }),
  statusCode: 200,
});
