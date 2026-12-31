"use strict";

exports.handler = async () => ({
  body: JSON.stringify({ release: 7, status: "ok" }),
  statusCode: 200,
});
