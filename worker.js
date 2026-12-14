'use strict';
const version=self.location?.search || '';
importScripts('./detector.js'+version);
importScripts('./fusion.js'+version);
self.onmessage=({data})=>self.postMessage(ColonyFusion.analyze(data));
