'use strict';
importScripts('./detector.js');
importScripts('./fusion.js');
self.onmessage=({data})=>self.postMessage(ColonyFusion.analyze(data));
