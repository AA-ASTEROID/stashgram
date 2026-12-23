// @electron/packager expects a default export, which plist removed in the versions that fix its security problem.
import * as plist from 'plist'
export default plist
