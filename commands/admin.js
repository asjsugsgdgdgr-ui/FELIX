"use strict";
const showAdmins = require("../FELIX/command-modules").admins;
async function admin(...args) { return showAdmins(...args); }
admin.aliases = ["ادمن", "adminlist"];
module.exports = admin;
