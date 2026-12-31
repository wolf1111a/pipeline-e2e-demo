"use strict";

exports.handler = async () => ({
  body: JSON.stringify({ release: 3, status: "ok" }),
  statusCode: 200,
});
