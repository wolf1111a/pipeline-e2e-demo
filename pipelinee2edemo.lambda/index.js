"use strict";

exports.handler = async () => ({
  body: JSON.stringify({ release: 8, status: "ok" }),
  statusCode: 200,
});
