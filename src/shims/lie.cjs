// jszip only falls back to the `lie` polyfill without a native Promise; its `immediate` dep injects <script> tags.
module.exports = Promise;
