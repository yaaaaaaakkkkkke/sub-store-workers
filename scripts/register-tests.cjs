// Workers overrides import sibling upstream modules; transform both source trees
// with the same Workers-first aliases used by the bundle.
const path = require('node:path');
require('@babel/register')({
    ...require('../.babelrc.js'),
    // A new Workers override changes alias resolution even for unchanged upstream importers.
    cache: false,
    babelrc: false,
    configFile: false,
    only: [path.resolve(__dirname, '../src'), path.resolve(__dirname, '../../Sub-Store/backend/src')],
});
