# Firefly Book
<em> - A Highlighting and Quote-Saving Tool - </em>


To download and use Firefly Book, first pull the contents of this repository into a folder. Next, find your browser below and follow the installation steps. If you cannot find your browser, the general steps include finding the extensions manager page for your browser, turning on "developer mode", and then uploading the Firefly Book folder through the "Load Unpacked" option. 

Firefly Book works best when it is pinned to your browser for easy access to the dashboard. The extension has a built-in guide that can be accessed by clicking the question mark in the top right of the dashboard.


## Features

- Highlight text on web pages and in PDFs (click the PDF icon in the dashboard to open the reader).
- Focus sessions: every highlight made during a session is also saved to one collection.
- Quicksave (★) to a collection of your choice, random quotes, notes, PNG export.
- Themes, fonts and highlight colors in Settings.

Fonts: quotes use Cambria and everything else Helvetica. Where Helvetica or the optional Garamond are not installed, the bundled TeX Gyre Heros and EB Garamond are used (licenses in `fonts`).

PDF reading uses [PDF.js](https://github.com/mozilla/pdf.js) (Apache 2.0), included in `vendor/pdfjs`. To highlight a PDF stored on your computer from its `file://` address, turn on "Allow access to file URLs" for the extension, or use **Open file** in the reader.


<br/>



### If on Chrome:

Go to chrome://extensions/ and turn on developer mode. Then, click "Load unpacked" and upload the Firefly Book folder. You may need to refresh the page for the extension to activate. 

### If on Firefox (temporary-only):

Download the repository to your device. Zip the folder so that "manifest.json" is a top-level file. On the Firefox browser, go to about:debugging. Click on This Firefox and click on Load Temporary Add-on. Upload your ZIP file. Note that this is method is a temporary add-on only; the data will be cleared when the Firefox browser is closed.


### If on Microsoft Edge: 

Click the three dots (...) on the top right of the browser and navigate to the Extensions option. Turn on developer mode, click "Load unpacked," and upload the Firefly Book Folder.
