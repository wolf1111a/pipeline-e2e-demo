"use strict";

exports.handler = async () => ({
  body: JSON.stringify({ release: 2, status: "ok" }),
  statusCode: 200,
});
