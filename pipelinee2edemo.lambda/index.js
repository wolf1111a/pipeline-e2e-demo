"use strict";

exports.handler = async () => ({
  body: JSON.stringify({ release: 4, status: "ok" }),
  statusCode: 200,
});
