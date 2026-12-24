module.exports = {
        
    buildFooter (req, res) {

        var footer_text = "Footer"
        const footerData = {footer_text: Date(),}
        
        return footerData
   }
};