# About this machine
This machine (equipment, setsubi) is called "AI自動投影機". It is an AI-assisted projection machine, for comparing the shape of a part with its projection drawing.
It was developed by 設計・技術課 (Design and Engineering Section) of 広島化成 (Hiroshima Kasei) and started operation on Christmas, 25 December 2026.
How it works: first, the camera attached on top captures an image of the part. Then a segmentation AI (SAM) takes the shape of the part's shadow out of the image and makes an outline of it. Finally, this outline is laid over the projection drawing (the drawing PDF) and compared with it. Whether they match is decided by a person looking at the screen.
"AI自動投影" is the name of the program that runs this machine.

# The screen
The tabs at the top are "Daily check", "Inspection" and "Settings". An open inspection stays as it is while another tab is open.
"Inspection" has the camera on the left, the drawing in the middle, the inspector on the right. On a narrow screen, "Open Inspector" at the top shows the right panel. At the top right: light / dark and language. The bottom line shows the present state, the state of SAM and the GPU memory.

# A new inspection
1. Press "Choose Drawing", search by part number, press "Open". For a PDF at hand use "Open PDF". Which buttons are shown is decided in Settings.
2. Put one part in the middle of the picture and press "Capture". For a picture file: "Open Image" below the camera, then "Capture".
3. The outline of the part in the middle appears by itself. Compare the orange area with the part: nothing outside, nothing missing, notches and holes right.
4. If it is right, press "Accept Mask". It is added to the sample list on the right. A capture alone is not saved.
5. Lay the outline over the drawing in the middle.
6. Press "Save".

# Daily check
It checks with a reference piece, a rectangle of 9 × 10 mm, that the camera has not moved. Once a day, before the first inspection. The "Daily check" tab shows today's result (Not done, OK, NG). Inspections are possible without it, but do it first.
1. Lay the piece flat inside the frame on the picture, upright or lying. Nothing else may be in the frame.
2. Press "Measure".
3. Look at the result. It is OK when the 10 mm side is 10 mm ± the tolerance. The 9 mm side is shown for reference and not judged.
When it is NG: do not start inspecting. Clean the piece, lay it flat and straight, measure again. Look whether something touches the camera or the lens. If it is still NG, tell the person in charge.
"Could not be measured" is not NG: the piece is not in the frame, sticks out of it, or has another shape because of dirt, a shadow or because it is another thing.

# When the outline is wrong
Left click adds a place that is missing (+ point). Right click removes a place that does not belong (− point). Another candidate can be chosen too. A wrong point: "Undo" below the camera.
"Please check" means that the picture is easy to get wrong, for example because of reflections: look closely and correct it.
Nothing found: put the part in the middle and capture again, or left-click the part.
A strong reflection can cut a piece out of the outline. Change the light or turn the part and capture again.

# Laying it over the drawing
Choose the sample in the list. On the drawing, drag with the left button to move the outline, with the right button to turn it. "Transform" on the right takes numbers for position and angle. "Line Properties" holds color, line type and thickness.
If the part was photographed from the other side and its outline is the mirror image of the drawing, press "Mirror (left-right)" above the drawing (the same button is in "Transform"). Pressing it again undoes it.
The first outline appears in the middle of the drawing. After that, a new sample takes over the placement of the sample before it.
A hidden outline is not in the result PDF.
To move only the view: wheel to zoom, drag with the middle button to pan. "Recenter Contour" moves only the view, never the outline.
Size: in the inspector under "Overlay Settings" "Draw at true size" gives the outline the size it has on the projection drawing. "Projection drawing scale" is how many times larger than the part the drawing is. The usual one is set in "Settings", "Drawings and saving" (10 times at first); for a drawing with another scale, change it for that inspection under "Overlay Settings". Only outlines captured after the size calibration have their true size. For others there is "Overlay Scale", which is only how large it looks.

# Saving and files
Press "Save" at the top. The inspection is always saved on this PC.
"Download PDF" is the result PDF with the outlines. "Download project" is the .hkai file for editing it further. Without a PDF button there is no result PDF.
With Google Drive: "Saved in Drive" means done. "Waiting to send to Drive" is sent again by itself. With a copy-to folder it is copied at every save. If either fails, the inspection is still saved on this PC.
After editing during a save, "Unsaved changes" stays: press "Save" once more.

# Opening a saved inspection
On this PC: "Load", then choose it from the list. Part of the name finds it.
In Google Drive: "Google Drive" inside "Load".
A .hkai file at hand: "Import project", then choose it from the list that opens.

# Closing
Make sure it is saved, then close the window. If something is not saved, a question appears.

# Troubleshooting
No camera picture: the camera panel shows the reason. Plug the USB cable straight into a USB 3 port of the PC. The same camera cannot be used together with HKAI_AIKENSA: close HKAI_AIKENSA first.
No outline, or "model missing": press "Download" of a model in Settings, "Outlining (SAM)".
The Desktop icon is gone: double-click create-desktop-shortcut in the bat folder.
"The crop does not fit": choose the area again in Settings, "Open camera and calibration".
The start takes long: on the day of an update it takes a few minutes. It starts without the internet too.

# Settings (person in charge)
"Settings" is a tab at the top, divided into "Drawings and saving", "Camera", "Outlining (SAM)", "Daily check", "Ai-chan" and "This program". Changes are used only after "Save settings".
Settings of the daily check: size of the piece (side used 10 mm, other side 9 mm), tolerance, where the piece lies (frame). How many mm one pixel is, is set in "Open camera and calibration", step 5, size calibration.
Drawing folder, projection drawing scale, where results go, copy-to folder, Google Drive, automatic outline, SAM model, automatic update, assistant.
"Open camera and calibration": which camera, rotation, brightness and color, crop (square), lens calibration, plate reference, size calibration.
Size calibration (step 5): lay the 9 x 10 mm reference piece flat where the parts lie, put the blue frame around it, press "Measure the piece", and when the lines lie on its sides "Register this size". The 10 mm side gives the size of a pixel, for outlines at true size and for the daily check. Do the lens calibration and the plate first, and do this again after them. Only surfaces at the height of the piece are right.
Calibration uses the A3 ArUco board. First capture it 8 times or more, tilted differently, for the lens. Then put it on the plate and register the plate. Only the plane at the height of the board is corrected. It is no guarantee of accuracy in mm.
Never change rotation, crop or calibration during an inspection: position and size of the next capture change. Use them from the next inspection on.

# Assistant
Ai-chan is an AI that runs only on this PC. No question and no picture is sent to the internet. It needs an NVIDIA graphics card.
"Ai-chan" in Settings turns her on and off, downloads the AI model, and decides whether she may be asked to operate.
What she may be asked to do: capture, accept the outline on the screen (the same as "Accept Mask"), open a drawing, open a saved inspection, save. Each time a question appears on the screen, and it is done only when a person answers "Yes". Before the "Yes" for an outline the person compares it with the part.
Talking: press the microphone button at the top of her window to start a conversation, and simply go on talking. After a silence she waits until somebody says her name, "Ai-chan". Press it again to switch the microphone off. While a question is open, a spoken "Yes" or "No" answers it too.
Mute: press the speaker button, and she is silent at once. Press it again, and she speaks again.
Before the first use, download the voice files under "Ai-chan" in Settings. For hearing (Whisper), choose large-v3-turbo (exact) or small (light). What is said is not stored.
On one PC together with Ai-chan of HKAI_AIKENSA the memory of the graphics card is too small: switch on only one of them.
