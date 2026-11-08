const path = require('path');
const fs = require('fs-extra');
const electron = require('electron');

module.exports = class Configuration {

    /**
     * Configuration for portable usage of the application
     * See also: https://github.com/electron/electron/blob/master/docs/api/app.md#appgetpathname
     * @param {Configuration} configuration Another configuration (object/structure) from which the properties shall be applied
     */
    constructor(configuration) {
        let options = configuration || {};
        let applicationExecutableDirectory = path.dirname(electron.app.getPath('exe'));
        this._applicationStartupURL = options['applicationStartupURL'] || 'hakuneko://cache/index.html';
        this._applicationCacheDirectory = options['applicationCacheDirectory'] || path.join(applicationExecutableDirectory, 'cache');
        this._applicationUserDataDirectory = options['applicationUserDataDirectory'] || path.join(applicationExecutableDirectory, 'userdata');
    }

    printInfo() {
        let separator = '-------------';
        console.log('');
        console.log(separator);
        console.log('Configuration');
        console.log(separator);
        console.log('Connector Protocol   :', this.connectorProtocol);
        console.log('Application Protocol :', this.applicationProtocol);
        console.log('Startup URL          :', this.applicationStartupURL);
        console.log('AppCache Directory   :', this.applicationCacheDirectory);
        console.log('UserData Directory   :', this.applicationUserDataDirectory);
        console.log('');
    }

    static get isPortableMode() {
        return fs.existsSync(electron.app.getPath('exe') + '.portable');
    }

    get applicationProtocol() {
        return new URL(this._applicationStartupURL).protocol.slice( 0, -1 );
    }

    get connectorProtocol() {
        return 'connector';
    }

    get applicationStartupURL() {
        return this._applicationStartupURL;
    }

    get applicationCacheDirectory() {
        return this._absolute(this._applicationCacheDirectory);
    }

    get applicationUserDataDirectory() {
        return this._absolute(this._applicationUserDataDirectory);
    }

    get applicationUserPluginsDirectory() {
        return path.join(this.applicationUserDataDirectory, 'hakuneko.plugins');
    }

    _absolute(endpoint) {
        return path.resolve(electron.app.getAppPath(), path.normalize(endpoint));
    }
};