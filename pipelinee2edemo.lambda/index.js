"use strict";

exports.handler = async () => ({
  body: JSON.stringify({ release: 5, status: "ok" }),
  statusCode: 200,
});
