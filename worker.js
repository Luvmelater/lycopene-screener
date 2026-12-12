'use strict';
importScripts('./detector.js');
self.onmessage = ({ data }) => self.postMessage(ColonyDetector.detect(data.frame, data.config));
